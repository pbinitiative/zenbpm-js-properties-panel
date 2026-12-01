'use strict';

var propertiesPanel = require('@bpmn-io/properties-panel');
var preact = require('@bpmn-io/properties-panel/preact');
var bpmnJsPropertiesPanel = require('bpmn-js-properties-panel');
var hooks = require('@bpmn-io/properties-panel/preact/hooks');

/**
 * Reserved target name used by the form designer. The matching
 * `zenbpm:Input` is auto-created / auto-updated by `setupFormSaveHandler`
 * and is system-managed — the modeller should not see it in the
 * user-editable input mapping list.
 */
const ZEN_FORM = 'ZEN_FORM';
function ZenFormProps(element) {
    if (element.type !== 'bpmn:UserTask')
        return [];
    return [
        {
            id: 'zenFormDesignButton',
            component: ZenFormDesignButtonEntry,
            isEdited: () => false,
        },
    ];
}
function getZenFormValue(element) {
    const bo = element.businessObject;
    const extensionElements = bo.extensionElements;
    if (!extensionElements)
        return '';
    const ioMapping = extensionElements.values?.find((e) => e.$type === 'zenbpm:IoMapping');
    if (!ioMapping)
        return '';
    const input = (ioMapping.inputParameters || []).find((p) => p.target === ZEN_FORM);
    if (!input?.source)
        return '';
    const src = input.source;
    if (src.startsWith('="') && src.endsWith('"')) {
        return src.slice(2, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    }
    return src;
}
function ZenFormDesignButtonEntry(props) {
    const { element } = props;
    const translate = bpmnJsPropertiesPanel.useService('translate');
    const handleClick = () => {
        const currentValue = getZenFormValue(element);
        document.dispatchEvent(new CustomEvent('bpmn-open-form-designer', {
            detail: { elementId: element.id, value: currentValue },
        }));
    };
    return preact.createElement('div', { class: 'bio-properties-panel-entry', style: 'padding: 0 10px 6px' }, preact.createElement('button', {
        type: 'button',
        onClick: handleClick,
        style: 'width: 100%; padding: 6px 12px; cursor: pointer; ' +
            'background: #4d90fe; color: white; border: none; border-radius: 3px; ' +
            'font-size: 13px; font-weight: 500;',
    }, translate('Design Form')));
}
// ─── Form variable scanning ──────────────────────────────────────────────────
function extractFormKeys(components) {
    const keys = [];
    for (const comp of components || []) {
        if (comp.key)
            keys.push(comp.key);
        if (comp.components)
            keys.push(...extractFormKeys(comp.components));
        if (comp.rows) {
            for (const row of comp.rows) {
                if (Array.isArray(row))
                    keys.push(...extractFormKeys(row));
            }
        }
        if (comp.columns) {
            for (const col of comp.columns) {
                if (col.components)
                    keys.push(...extractFormKeys(col.components));
            }
        }
    }
    return keys;
}
function scanFormVariables(formJson) {
    try {
        const schema = JSON.parse(formJson);
        return extractFormKeys(schema.components || []);
    }
    catch {
        console.warn('[ZenBPM] Failed to parse form JSON for variable scanning');
        return [];
    }
}
/**
 * Form field keys currently defined in the element's ZEN_FORM schema.
 * Used by the Output mapping group to badge rows auto-created from a
 * form field. Returns [] when there is no form / an unparsable form.
 */
function getFormFieldKeys(element) {
    const formJson = getZenFormValue(element);
    if (!formJson)
        return [];
    return scanFormVariables(formJson);
}
/**
 * Additive, non-destructive sync: create an output for any form field
 * lacking a matching one; never delete existing (incl. manual) outputs.
 */
function syncOutputMappings(element, injector, variableKeys) {
    if (variableKeys.length === 0)
        return;
    const commandStack = injector.get('commandStack');
    const bpmnFactory = injector.get('bpmnFactory');
    const bo = element.businessObject;
    let extensionElements = bo.extensionElements;
    const commands = [];
    if (!extensionElements) {
        extensionElements = bpmnFactory.create('bpmn:ExtensionElements', {
            values: [],
        });
        extensionElements.$parent = bo;
        commands.push({
            cmd: 'element.updateModdleProperties',
            context: {
                element,
                moddleElement: bo,
                properties: { extensionElements },
            },
        });
    }
    let ioMapping = (extensionElements.values || []).find((e) => e.$instanceOf('zenbpm:IoMapping'));
    if (!ioMapping) {
        ioMapping = bpmnFactory.create('zenbpm:IoMapping', {
            inputParameters: [],
            outputParameters: [],
        });
        ioMapping.$parent = extensionElements;
        commands.push({
            cmd: 'element.updateModdleProperties',
            context: {
                element,
                moddleElement: extensionElements,
                properties: {
                    values: [...(extensionElements.values || []), ioMapping],
                },
            },
        });
    }
    const existingOutputs = ioMapping.outputParameters || [];
    const existingSources = new Set(existingOutputs.map((o) => o.source));
    const outputs = [...existingOutputs];
    const seenKeys = new Set();
    for (const key of variableKeys) {
        if (seenKeys.has(key))
            continue;
        seenKeys.add(key);
        const source = `=${key}`;
        if (existingSources.has(source))
            continue;
        const output = bpmnFactory.create('zenbpm:Output', { source, target: key });
        output.$parent = ioMapping;
        outputs.push(output);
    }
    // Only touch the model when we actually added outputs.
    if (outputs.length > existingOutputs.length) {
        commands.push({
            cmd: 'element.updateModdleProperties',
            context: { element, moddleElement: ioMapping, properties: { outputParameters: outputs } },
        });
    }
    else if (commands.length === 0) {
        return;
    }
    commandStack.execute('properties-panel.multi-command-executor', commands);
}
// ─── Form save handler ───────────────────────────────────────────────────────
const lastFormValueByElement = new Map();
function setupFormSaveHandler(injector) {
    const eventBus = injector.get('eventBus');
    eventBus.on('commandStack.element.updateModdleProperties.executed', (event) => {
        const { context } = event;
        if (!context)
            return;
        const { moddleElement, properties, element } = context;
        if (!element || element.type !== 'bpmn:UserTask')
            return;
        // Trigger on both form-edit (Input.source updated) and form-create
        // (new ZEN_FORM Input added via IoMapping.inputParameters). Without
        // the create case the sync only fires on the second save.
        const inputUpdated = moddleElement?.$type === 'zenbpm:Input' &&
            moddleElement.target === ZEN_FORM &&
            properties?.source !== undefined;
        const inputCreated = moddleElement?.$type === 'zenbpm:IoMapping' &&
            Array.isArray(properties?.inputParameters) &&
            properties.inputParameters.some((p) => p?.target === ZEN_FORM);
        if (!inputUpdated && !inputCreated)
            return;
        // Defer to avoid nested commandStack.execute() while stack is mid-execution
        setTimeout(() => {
            const formJson = getZenFormValue(element);
            if (!formJson)
                return;
            if (lastFormValueByElement.get(element.id) === formJson)
                return;
            lastFormValueByElement.set(element.id, formJson);
            const variableKeys = scanFormVariables(formJson);
            syncOutputMappings(element, injector, variableKeys);
        }, 0);
    });
}

/**
 * Return the first extension element of `type` from the given business object,
 * or undefined if none exists.
 */
function getExtensionElement(bo, type) {
    const ext = bo.extensionElements;
    if (!ext)
        return undefined;
    return (ext.values || []).find((e) => e.$instanceOf(type));
}
/**
 * Answer the `bpmn:ExtensionElements` of `bo`. When it is missing, push the
 * command creating it onto `commands` for one
 * `properties-panel.multi-command-executor` step, and answer the new one,
 * which a later command of the same step can update.
 */
function ensureExtensionElements(element, bo, bpmnFactory, commands) {
    if (bo.extensionElements)
        return bo.extensionElements;
    const extensionElements = bpmnFactory.create('bpmn:ExtensionElements', { values: [] });
    extensionElements.$parent = bo;
    commands.push({
        cmd: 'element.updateModdleProperties',
        context: { element, moddleElement: bo, properties: { extensionElements } },
    });
    return extensionElements;
}
/**
 * Answer the extension element of `type` of `bo`. When it is missing, push
 * the commands creating it with `props`, and `bpmn:ExtensionElements` too
 * where that is missing, onto `commands` for one
 * `properties-panel.multi-command-executor` step, and answer the new element,
 * which a later command of the same step can update.
 */
function ensureExtensionElement(element, bo, type, bpmnFactory, commands, props = {}) {
    const extensionElements = ensureExtensionElements(element, bo, bpmnFactory, commands);
    const existing = (extensionElements.values || []).find((e) => e.$instanceOf(type));
    if (existing)
        return existing;
    const created = bpmnFactory.create(type, props);
    created.$parent = extensionElements;
    commands.push({
        cmd: 'element.updateModdleProperties',
        context: {
            element,
            moddleElement: extensionElements,
            properties: { values: [...(extensionElements.values || []), created] },
        },
    });
    return created;
}
/**
 * Update properties on an existing extension element, or create a new one
 * inside bpmn:ExtensionElements if it does not yet exist.
 *
 * Uses `properties-panel.multi-command-executor` so all mutations land as
 * a single undo-able step.
 */
function updateExtensionElementProps(element, bo, type, props, bpmnFactory, commandStack) {
    const commands = [];
    const existing = getExtensionElement(bo, type);
    if (existing) {
        commands.push({
            cmd: 'element.updateModdleProperties',
            context: { element, moddleElement: existing, properties: props },
        });
    }
    else {
        ensureExtensionElement(element, bo, type, bpmnFactory, commands, props);
    }
    commandStack.execute('properties-panel.multi-command-executor', commands);
}
/**
 * Remove all extension elements of `type` from `bo`. No-op if none exist.
 * Executes a single undoable command.
 */
function removeExtensionElement(element, bo, type, commandStack) {
    const extensionElements = bo.extensionElements;
    if (!extensionElements)
        return;
    const matching = (extensionElements.values || []).filter((e) => e.$instanceOf(type));
    if (!matching.length)
        return;
    keepExtensionValues(element, bo, (extensionElements.values || []).filter((e) => !e.$instanceOf(type)), commandStack);
}
/**
 * Remove one extension element of `bo` and leave every other one, those of
 * its own type included. No-op if `bo` does not carry it. Executes a single
 * undoable command.
 */
function removeExtensionValue(element, bo, value, commandStack) {
    const values = bo.extensionElements?.values || [];
    if (!values.includes(value))
        return;
    keepExtensionValues(element, bo, values.filter((other) => other !== value), commandStack);
}
function keepExtensionValues(element, bo, remainingValues, commandStack) {
    if (remainingValues.length === 0) {
        // Removing the last value would leave an empty <bpmn:extensionElements>
        // container (dirty XML). Drop the container from the parent instead —
        // mirrors the handling in `removeParam` (IoMappingProps.ts).
        commandStack.execute('element.updateModdleProperties', {
            element,
            moddleElement: bo,
            properties: { extensionElements: undefined },
        });
    }
    else {
        commandStack.execute('element.updateModdleProperties', {
            element,
            moddleElement: bo.extensionElements,
            properties: { values: remainingValues },
        });
    }
}
/**
 * Atomically swap extension elements: remove all instances of `removeType` and
 * ensure exactly one instance of `createType` exists.  Both changes land as a
 * single undoable step via `properties-panel.multi-command-executor`.
 *
 * Used when toggling mutually-exclusive extension elements (e.g. switching a
 * BusinessRuleTask between a CalledDecision and a TaskDefinition).
 */
function switchExtensionElement(element, bo, removeType, createType, bpmnFactory, commandStack) {
    const commands = [];
    const extensionElements = ensureExtensionElements(element, bo, bpmnFactory, commands);
    const currentValues = extensionElements.values || [];
    const hasRemoveType = currentValues.some((e) => e.$instanceOf(removeType));
    const hasCreateType = currentValues.some((e) => e.$instanceOf(createType));
    // Already in the desired state — nothing to do
    if (!hasRemoveType && hasCreateType)
        return;
    let newValues = currentValues.filter((e) => !e.$instanceOf(removeType));
    if (!hasCreateType) {
        const created = bpmnFactory.create(createType, {});
        created.$parent = extensionElements;
        newValues = [...newValues, created];
    }
    commands.push({
        cmd: 'element.updateModdleProperties',
        context: { element, moddleElement: extensionElements, properties: { values: newValues } },
    });
    commandStack.execute('properties-panel.multi-command-executor', commands);
}

// Service-task-like elements use zenbpm:TaskDefinition for worker type and
// retries. User Tasks use the same extension for the configurable job type only.
const SERVICE_TASK_TYPES = new Set([
    'bpmn:ServiceTask',
    'bpmn:BusinessRuleTask',
    'bpmn:ScriptTask',
    'bpmn:SendTask',
]);
/**
 * A Message Intermediate Throw Event is executed by the engine as a job, the
 * same way as a Send Task, so it is configured via zenbpm:TaskDefinition
 * rather than via a referenced bpmn:Message.
 */
function isMessageThrowEvent(element) {
    if (element.type !== 'bpmn:IntermediateThrowEvent')
        return false;
    const eventDefinitions = element.businessObject?.eventDefinitions || [];
    return eventDefinitions.some((def) => def.$instanceOf('bpmn:MessageEventDefinition'));
}
function isServiceTaskLike(element) {
    return SERVICE_TASK_TYPES.has(element.type) || isMessageThrowEvent(element);
}
// ─── entry components ────────────────────────────────────────────────────────
function TypeEntry$1(props) {
    const { element } = props;
    const commandStack = bpmnJsPropertiesPanel.useService('commandStack');
    const bpmnFactory = bpmnJsPropertiesPanel.useService('bpmnFactory');
    const translate = bpmnJsPropertiesPanel.useService('translate');
    const debounce = bpmnJsPropertiesPanel.useService('debounceInput');
    const bo = element.businessObject;
    const getValue = () => getExtensionElement(bo, 'zenbpm:TaskDefinition')?.type ?? '';
    const setValue = (value) => updateExtensionElementProps(element, bo, 'zenbpm:TaskDefinition', { type: value }, bpmnFactory, commandStack);
    return propertiesPanel.TextFieldEntry({ element, id: 'zenbpm-taskDef-type', label: translate('Type'), getValue, setValue, debounce });
}
function RetriesEntry$1(props) {
    const { element } = props;
    const commandStack = bpmnJsPropertiesPanel.useService('commandStack');
    const bpmnFactory = bpmnJsPropertiesPanel.useService('bpmnFactory');
    const translate = bpmnJsPropertiesPanel.useService('translate');
    const debounce = bpmnJsPropertiesPanel.useService('debounceInput');
    const bo = element.businessObject;
    const getValue = () => getExtensionElement(bo, 'zenbpm:TaskDefinition')?.retries ?? '';
    const setValue = (value) => updateExtensionElementProps(element, bo, 'zenbpm:TaskDefinition', { retries: value }, bpmnFactory, commandStack);
    return propertiesPanel.TextFieldEntry({ element, id: 'zenbpm-taskDef-retries', label: translate('Retries'), getValue, setValue, debounce });
}
// ─── exported entry list ─────────────────────────────────────────────────────
function TaskDefinitionProps(element) {
    const typeEntry = {
        id: 'zenbpm-taskDef-type',
        component: TypeEntry$1,
        isEdited: propertiesPanel.isTextFieldEntryEdited,
    };
    if (element.type === 'bpmn:UserTask')
        return [typeEntry];
    if (!isServiceTaskLike(element))
        return [];
    return [
        typeEntry,
        { id: 'zenbpm-taskDef-retries', component: RetriesEntry$1, isEdited: propertiesPanel.isTextFieldEntryEdited },
    ];
}

/**
 * Normalise a raw stored value for display inside a `FeelEntry` with
 * `feel: 'required'`.
 *
 * `FeelEntry` expects values to carry the `=` prefix that marks them as FEEL
 * expressions (e.g. `=myVariable`, `=[1,2,3]`).  Older data saved without
 * the prefix is transparently upgraded on read so the editor shows it
 * correctly, and the next save will persist the `=`.
 *
 * @example
 *   // In a FeelEntry getValue:
 *   const getValue = () => getFeelValue(param.source);
 */
function getFeelValue(stored) {
    if (!stored)
        return '';
    return stored.startsWith('=') ? stored : '=' + stored;
}
/**
 * Read the FEEL body from a `bpmn:FormalExpression` element.
 * Returns an empty string when the expression does not exist yet.
 */
function getFormalExpressionValue(expression) {
    return expression?.body ?? '';
}
/**
 * Create, update, or remove a `bpmn:FormalExpression` child property.
 *
 * - When `value` is empty the property is cleared (`undefined`).
 * - When the expression already exists its `body` is updated in-place.
 * - Otherwise a new `bpmn:FormalExpression` is created and attached.
 *
 * @param element        The diagram element (needed by the command stack).
 * @param moddleElement  The parent moddle object that owns the expression.
 * @param prop           Property name on `moddleElement` (e.g. `'conditionExpression'`).
 * @param value          New FEEL body value coming from `FeelEntry`.
 * @param bpmnFactory    Injected bpmn factory.
 * @param commandStack   Injected command stack.
 */
function setFormalExpression(element, moddleElement, prop, value, bpmnFactory, commandStack) {
    if (!value) {
        commandStack.execute('element.updateModdleProperties', {
            element,
            moddleElement,
            properties: { [prop]: undefined },
        });
    }
    else if (moddleElement[prop]) {
        commandStack.execute('element.updateModdleProperties', {
            element,
            moddleElement: moddleElement[prop],
            properties: { body: value },
        });
    }
    else {
        const expr = bpmnFactory.create('bpmn:FormalExpression', { body: value });
        commandStack.execute('element.updateModdleProperties', {
            element,
            moddleElement,
            properties: { [prop]: expr },
        });
    }
}

// ─── helpers ─────────────────────────────────────────────────────────────────
function makeFeelEntry(id, labelKey, extensionType, prop) {
    return function Entry(props) {
        const { element } = props;
        const commandStack = bpmnJsPropertiesPanel.useService('commandStack');
        const bpmnFactory = bpmnJsPropertiesPanel.useService('bpmnFactory');
        const translate = bpmnJsPropertiesPanel.useService('translate');
        const debounce = bpmnJsPropertiesPanel.useService('debounceInput');
        const bo = element.businessObject;
        const getValue = () => getFeelValue(getExtensionElement(bo, extensionType)?.[prop]);
        const setValue = (value) => updateExtensionElementProps(element, bo, extensionType, { [prop]: value }, bpmnFactory, commandStack);
        return propertiesPanel.FeelEntry({ element, id, label: translate(labelKey), feel: 'required', getValue, setValue, debounce });
    };
}
// ─── entry components ────────────────────────────────────────────────────────
const AssigneeEntry = makeFeelEntry('zenbpm-assign-assignee', 'Assignee', 'zenbpm:AssignmentDefinition', 'assignee');
const CandidateGroupsEntry = makeFeelEntry('zenbpm-assign-candidateGroups', 'Candidate groups', 'zenbpm:AssignmentDefinition', 'candidateGroups');
const CandidateUsersEntry = makeFeelEntry('zenbpm-assign-candidateUsers', 'Candidate users', 'zenbpm:AssignmentDefinition', 'candidateUsers');
const DueDateEntry = makeFeelEntry('zenbpm-assign-dueDate', 'Due date', 'zenbpm:TaskSchedule', 'dueDate');
const FollowUpDateEntry = makeFeelEntry('zenbpm-assign-followUpDate', 'Follow-up date', 'zenbpm:TaskSchedule', 'followUpDate');
function PriorityEntry(props) {
    const { element } = props;
    const commandStack = bpmnJsPropertiesPanel.useService('commandStack');
    const bpmnFactory = bpmnJsPropertiesPanel.useService('bpmnFactory');
    const translate = bpmnJsPropertiesPanel.useService('translate');
    const debounce = bpmnJsPropertiesPanel.useService('debounceInput');
    const bo = element.businessObject;
    const getValue = () => getExtensionElement(bo, 'zenbpm:PriorityDefinition')?.priority ?? '';
    const setValue = (value) => {
        const priorityDefinition = getExtensionElement(bo, 'zenbpm:PriorityDefinition');
        const isNullValue = value === null || value === '' || value === undefined;
        if (priorityDefinition && isNullValue) {
            // clear → remove the priority definition
            removeExtensionElement(element, bo, 'zenbpm:PriorityDefinition', commandStack);
        }
        else if (priorityDefinition && !isNullValue) {
            // update in place
            commandStack.execute('element.updateModdleProperties', {
                element,
                moddleElement: priorityDefinition,
                properties: { priority: value },
            });
        }
        else if (!priorityDefinition && !isNullValue) {
            // create (handles container creation atomically)
            updateExtensionElementProps(element, bo, 'zenbpm:PriorityDefinition', { priority: value }, bpmnFactory, commandStack);
        }
    };
    return propertiesPanel.FeelEntry({
        element,
        id: 'zenbpm-assign-priority',
        label: translate('Priority'),
        feel: 'optional',
        getValue,
        setValue,
        debounce,
    });
}
// ─── exported entry list ─────────────────────────────────────────────────────
function AssignmentDefinitionProps(element) {
    if (element.type !== 'bpmn:UserTask')
        return [];
    return [
        { id: 'zenbpm-assign-assignee', component: AssigneeEntry, isEdited: propertiesPanel.isFeelEntryEdited },
        { id: 'zenbpm-assign-candidateGroups', component: CandidateGroupsEntry, isEdited: propertiesPanel.isFeelEntryEdited },
        { id: 'zenbpm-assign-candidateUsers', component: CandidateUsersEntry, isEdited: propertiesPanel.isFeelEntryEdited },
        { id: 'zenbpm-assign-dueDate', component: DueDateEntry, isEdited: propertiesPanel.isFeelEntryEdited },
        { id: 'zenbpm-assign-followUpDate', component: FollowUpDateEntry, isEdited: propertiesPanel.isFeelEntryEdited },
        { id: 'zenbpm-assign-priority', component: PriorityEntry, isEdited: propertiesPanel.isFeelEntryEdited },
    ];
}

// ─── constants ───────────────────────────────────────────────────────────────
const BINDING_OPTIONS = [
    { value: 'latest', label: 'Latest' },
    { value: 'versionTag', label: 'Version tag' },
];
// ─── entry component factories ───────────────────────────────────────────────
// Call these once at module level in the consumer file to get a stable function
// reference. Never call inside getGroups / a Props function — a new reference
// each render causes Preact to unmount and remount the entry (lost focus, etc.).
function makeBindingTypeEntry(idPrefix, extensionType) {
    return function BindingTypeEntry(props) {
        const { element } = props;
        const commandStack = bpmnJsPropertiesPanel.useService('commandStack');
        const bpmnFactory = bpmnJsPropertiesPanel.useService('bpmnFactory');
        const translate = bpmnJsPropertiesPanel.useService('translate');
        const bo = element.businessObject;
        const getValue = () => getExtensionElement(bo, extensionType)?.bindingType ?? 'latest';
        const setValue = (value) => updateExtensionElementProps(element, bo, extensionType, { bindingType: value }, bpmnFactory, commandStack);
        const getOptions = () => BINDING_OPTIONS.map(({ value, label }) => ({ value, label: translate(label) }));
        return propertiesPanel.SelectEntry({ element, id: `${idPrefix}-bindingType`, label: translate('Binding'), getValue, setValue, getOptions });
    };
}
function makeVersionTagEntry(idPrefix, extensionType) {
    return function VersionTagEntry(props) {
        const { element } = props;
        const commandStack = bpmnJsPropertiesPanel.useService('commandStack');
        const bpmnFactory = bpmnJsPropertiesPanel.useService('bpmnFactory');
        const translate = bpmnJsPropertiesPanel.useService('translate');
        const debounce = bpmnJsPropertiesPanel.useService('debounceInput');
        const bo = element.businessObject;
        const getValue = () => getExtensionElement(bo, extensionType)?.versionTag ?? '';
        const setValue = (value) => updateExtensionElementProps(element, bo, extensionType, { versionTag: value }, bpmnFactory, commandStack);
        return propertiesPanel.TextFieldEntry({ element, id: `${idPrefix}-versionTag`, label: translate('Version tag'), getValue, setValue, debounce });
    };
}
// ─── conditional entry list helper ───────────────────────────────────────────
// Pass the pre-created (module-level) component instances so references are stable.
function bindingEntries(idPrefix, bindingTypeComponent, versionTagComponent, element, extensionType) {
    const currentBinding = getExtensionElement(element.businessObject, extensionType)?.bindingType ?? 'latest';
    const entries = [
        { id: `${idPrefix}-bindingType`, component: bindingTypeComponent, isEdited: propertiesPanel.isSelectEntryEdited },
    ];
    if (currentBinding === 'versionTag') {
        entries.push({ id: `${idPrefix}-versionTag`, component: versionTagComponent, isEdited: propertiesPanel.isTextFieldEntryEdited });
    }
    return entries;
}

const TYPE$4 = 'zenbpm:CalledElement';
const ID$2 = 'zenbpm-calledEl';
// Module-level component instances — stable references, never recreated on render.
const BindingTypeEntry$1 = makeBindingTypeEntry(ID$2, TYPE$4);
const BindingVersionTagEntry$1 = makeVersionTagEntry(ID$2, TYPE$4);
// ─── entry components ────────────────────────────────────────────────────────
function ProcessIdEntry(props) {
    const { element } = props;
    const commandStack = bpmnJsPropertiesPanel.useService('commandStack');
    const bpmnFactory = bpmnJsPropertiesPanel.useService('bpmnFactory');
    const translate = bpmnJsPropertiesPanel.useService('translate');
    const debounce = bpmnJsPropertiesPanel.useService('debounceInput');
    const bo = element.businessObject;
    const getValue = () => getExtensionElement(bo, TYPE$4)?.processId ?? '';
    const setValue = (value) => updateExtensionElementProps(element, bo, TYPE$4, { processId: value }, bpmnFactory, commandStack);
    return propertiesPanel.TextFieldEntry({ element, id: `${ID$2}-processId`, label: translate('Process ID'), getValue, setValue, debounce });
}
// ─── exported entry list ─────────────────────────────────────────────────────
function CalledElementProps(element) {
    if (element.type !== 'bpmn:CallActivity')
        return [];
    return [
        { id: `${ID$2}-processId`, component: ProcessIdEntry, isEdited: propertiesPanel.isTextFieldEntryEdited },
        ...bindingEntries(ID$2, BindingTypeEntry$1, BindingVersionTagEntry$1, element, TYPE$4),
    ];
}

const TYPE$3 = 'zenbpm:CalledDecision';
const ID$1 = 'zenbpm-calledDecision';
// Module-level component instances — stable references, never recreated on render.
const BindingTypeEntry = makeBindingTypeEntry(ID$1, TYPE$3);
const BindingVersionTagEntry = makeVersionTagEntry(ID$1, TYPE$3);
// ─── entry components ────────────────────────────────────────────────────────
function DecisionIdEntry(props) {
    const { element } = props;
    const commandStack = bpmnJsPropertiesPanel.useService('commandStack');
    const bpmnFactory = bpmnJsPropertiesPanel.useService('bpmnFactory');
    const translate = bpmnJsPropertiesPanel.useService('translate');
    const debounce = bpmnJsPropertiesPanel.useService('debounceInput');
    const bo = element.businessObject;
    const getValue = () => getExtensionElement(bo, TYPE$3)?.decisionId ?? '';
    const setValue = (value) => updateExtensionElementProps(element, bo, TYPE$3, { decisionId: value }, bpmnFactory, commandStack);
    return propertiesPanel.TextFieldEntry({ element, id: `${ID$1}-decisionId`, label: translate('Decision ID'), getValue, setValue, debounce });
}
function ResultVariableEntry(props) {
    const { element } = props;
    const commandStack = bpmnJsPropertiesPanel.useService('commandStack');
    const bpmnFactory = bpmnJsPropertiesPanel.useService('bpmnFactory');
    const translate = bpmnJsPropertiesPanel.useService('translate');
    const debounce = bpmnJsPropertiesPanel.useService('debounceInput');
    const bo = element.businessObject;
    const getValue = () => getExtensionElement(bo, TYPE$3)?.resultVariable ?? '';
    const setValue = (value) => updateExtensionElementProps(element, bo, TYPE$3, { resultVariable: value }, bpmnFactory, commandStack);
    return propertiesPanel.TextFieldEntry({ element, id: `${ID$1}-resultVariable`, label: translate('Result variable'), getValue, setValue, debounce });
}
// ─── exported entry list ─────────────────────────────────────────────────────
function CalledDecisionProps(element) {
    if (element.type !== 'bpmn:BusinessRuleTask')
        return [];
    return [
        { id: `${ID$1}-decisionId`, component: DecisionIdEntry, isEdited: propertiesPanel.isTextFieldEntryEdited },
        ...bindingEntries(ID$1, BindingTypeEntry, BindingVersionTagEntry, element, TYPE$3),
        { id: `${ID$1}-resultVariable`, component: ResultVariableEntry, isEdited: propertiesPanel.isTextFieldEntryEdited },
    ];
}

// ─── constants ───────────────────────────────────────────────────────────────
const IMPLEMENTATION_OPTIONS = [
    { value: 'dmnDecision', label: 'DMN decision' },
    { value: 'jobWorker', label: 'Job worker' },
];
// ─── helpers ─────────────────────────────────────────────────────────────────
/**
 * Infer the current implementation type from extension elements:
 * - zenbpm:TaskDefinition present  → 'jobWorker'
 * - otherwise (zenbpm:CalledDecision or nothing) → 'dmnDecision'
 */
function getImplementationType(element) {
    return getExtensionElement(element.businessObject, 'zenbpm:TaskDefinition')
        ? 'jobWorker'
        : 'dmnDecision';
}
// ─── entry component ─────────────────────────────────────────────────────────
function ImplementationEntry(props) {
    const { element } = props;
    const commandStack = bpmnJsPropertiesPanel.useService('commandStack');
    const bpmnFactory = bpmnJsPropertiesPanel.useService('bpmnFactory');
    const translate = bpmnJsPropertiesPanel.useService('translate');
    const bo = element.businessObject;
    const getValue = () => getImplementationType(element);
    const setValue = (value) => {
        if (value === 'jobWorker') {
            switchExtensionElement(element, bo, 'zenbpm:CalledDecision', 'zenbpm:TaskDefinition', bpmnFactory, commandStack);
        }
        else {
            switchExtensionElement(element, bo, 'zenbpm:TaskDefinition', 'zenbpm:CalledDecision', bpmnFactory, commandStack);
        }
    };
    const getOptions = () => IMPLEMENTATION_OPTIONS.map(({ value, label }) => ({ value, label: translate(label) }));
    return propertiesPanel.SelectEntry({
        element,
        id: 'zenbpm-implementation-type',
        label: translate('Implementation'),
        getValue,
        setValue,
        getOptions,
    });
}
// ─── exported entry list ─────────────────────────────────────────────────────
function ImplementationProps(_element) {
    return [
        { id: 'zenbpm-implementation-type', component: ImplementationEntry, isEdited: propertiesPanel.isSelectEntryEdited },
    ];
}

// ─── entry component ─────────────────────────────────────────────────────────
function VersionTagEntry(props) {
    const { element } = props;
    const commandStack = bpmnJsPropertiesPanel.useService('commandStack');
    const bpmnFactory = bpmnJsPropertiesPanel.useService('bpmnFactory');
    const translate = bpmnJsPropertiesPanel.useService('translate');
    const debounce = bpmnJsPropertiesPanel.useService('debounceInput');
    // Version tag sits on the process business object.
    // For the canvas root the bo IS the process; for a sub-process it is too.
    const bo = element.businessObject;
    const getValue = () => getExtensionElement(bo, 'zenbpm:VersionTag')?.value ?? '';
    const setValue = (value) => updateExtensionElementProps(element, bo, 'zenbpm:VersionTag', { value }, bpmnFactory, commandStack);
    return propertiesPanel.TextFieldEntry({
        element,
        id: 'zenbpm-versionTag-value',
        label: translate('Version tag'),
        getValue,
        setValue,
        debounce,
    });
}
// ─── exported entry list ─────────────────────────────────────────────────────
function VersionTagProps(element) {
    // Show only on the process root (bpmn:Process); sub-processes use their own version lifecycle
    if (element.type !== 'bpmn:Process')
        return [];
    return [
        { id: 'zenbpm-versionTag-value', component: VersionTagEntry, isEdited: propertiesPanel.isTextFieldEntryEdited },
    ];
}

const TYPE$2 = 'zenbpm:LoopCharacteristics';
// ─── helpers ─────────────────────────────────────────────────────────────────
/**
 * Return the bpmn:MultiInstanceLoopCharacteristics of an element, or null.
 */
function getMultiInstanceLoopCharacteristics(element) {
    const lc = element.businessObject?.loopCharacteristics;
    if (!lc || !lc.$instanceOf('bpmn:MultiInstanceLoopCharacteristics'))
        return null;
    return lc;
}
function getZenbpmLoopCharacteristics(element) {
    const lc = getMultiInstanceLoopCharacteristics(element);
    return lc ? getExtensionElement(lc, TYPE$2) : undefined;
}
// ─── entry components ────────────────────────────────────────────────────────
/**
 * FEEL expression — the collection to iterate over (e.g. `= items`)
 */
function InputCollectionEntry(props) {
    const { element } = props;
    const commandStack = bpmnJsPropertiesPanel.useService('commandStack');
    const bpmnFactory = bpmnJsPropertiesPanel.useService('bpmnFactory');
    const translate = bpmnJsPropertiesPanel.useService('translate');
    const debounce = bpmnJsPropertiesPanel.useService('debounceInput');
    const lc = getMultiInstanceLoopCharacteristics(element);
    const getValue = () => getZenbpmLoopCharacteristics(element)?.inputCollection ?? '';
    const setValue = (value) => updateExtensionElementProps(element, lc, TYPE$2, { inputCollection: value }, bpmnFactory, commandStack);
    return propertiesPanel.FeelEntry({
        element,
        id: 'zenbpm-multiInstance-inputCollection',
        label: translate('Input collection'),
        feel: 'required',
        getValue,
        setValue,
        debounce,
    });
}
/**
 * Plain variable name — what each iteration element is called (e.g. `item`)
 */
function InputElementEntry(props) {
    const { element } = props;
    const commandStack = bpmnJsPropertiesPanel.useService('commandStack');
    const bpmnFactory = bpmnJsPropertiesPanel.useService('bpmnFactory');
    const translate = bpmnJsPropertiesPanel.useService('translate');
    const debounce = bpmnJsPropertiesPanel.useService('debounceInput');
    const lc = getMultiInstanceLoopCharacteristics(element);
    const getValue = () => getZenbpmLoopCharacteristics(element)?.inputElement ?? '';
    const setValue = (value) => updateExtensionElementProps(element, lc, TYPE$2, { inputElement: value }, bpmnFactory, commandStack);
    return propertiesPanel.TextFieldEntry({
        element,
        id: 'zenbpm-multiInstance-inputElement',
        label: translate('Input element'),
        getValue,
        setValue,
        debounce,
    });
}
/**
 * Plain variable name — where to collect the results (e.g. `results`)
 */
function OutputCollectionEntry(props) {
    const { element } = props;
    const commandStack = bpmnJsPropertiesPanel.useService('commandStack');
    const bpmnFactory = bpmnJsPropertiesPanel.useService('bpmnFactory');
    const translate = bpmnJsPropertiesPanel.useService('translate');
    const debounce = bpmnJsPropertiesPanel.useService('debounceInput');
    const lc = getMultiInstanceLoopCharacteristics(element);
    const getValue = () => getZenbpmLoopCharacteristics(element)?.outputCollection ?? '';
    const setValue = (value) => updateExtensionElementProps(element, lc, TYPE$2, { outputCollection: value }, bpmnFactory, commandStack);
    return propertiesPanel.TextFieldEntry({
        element,
        id: 'zenbpm-multiInstance-outputCollection',
        label: translate('Output collection'),
        getValue,
        setValue,
        debounce,
    });
}
/**
 * FEEL expression — the value contributed to the output collection by each iteration
 */
function OutputElementEntry(props) {
    const { element } = props;
    const commandStack = bpmnJsPropertiesPanel.useService('commandStack');
    const bpmnFactory = bpmnJsPropertiesPanel.useService('bpmnFactory');
    const translate = bpmnJsPropertiesPanel.useService('translate');
    const debounce = bpmnJsPropertiesPanel.useService('debounceInput');
    const lc = getMultiInstanceLoopCharacteristics(element);
    const getValue = () => getZenbpmLoopCharacteristics(element)?.outputElement ?? '';
    const setValue = (value) => updateExtensionElementProps(element, lc, TYPE$2, { outputElement: value }, bpmnFactory, commandStack);
    return propertiesPanel.FeelEntry({
        element,
        id: 'zenbpm-multiInstance-outputElement',
        label: translate('Output element'),
        feel: 'required',
        getValue,
        setValue,
        debounce,
    });
}
function CompletionConditionEntry(props) {
    const { element } = props;
    const commandStack = bpmnJsPropertiesPanel.useService('commandStack');
    const bpmnFactory = bpmnJsPropertiesPanel.useService('bpmnFactory');
    const translate = bpmnJsPropertiesPanel.useService('translate');
    const debounce = bpmnJsPropertiesPanel.useService('debounceInput');
    const lc = getMultiInstanceLoopCharacteristics(element);
    const getValue = () => getFormalExpressionValue(lc.completionCondition);
    const setValue = (value) => setFormalExpression(element, lc, 'completionCondition', value, bpmnFactory, commandStack);
    return propertiesPanel.FeelEntry({
        element,
        id: 'zenbpm-multiInstance-completionCondition',
        label: translate('Completion condition'),
        feel: 'required',
        getValue,
        setValue,
        debounce,
    });
}
// ─── exported entry list ─────────────────────────────────────────────────────
function MultiInstanceProps(element) {
    if (!getMultiInstanceLoopCharacteristics(element))
        return [];
    return [
        { id: 'zenbpm-multiInstance-inputCollection', component: InputCollectionEntry, isEdited: propertiesPanel.isFeelEntryEdited },
        { id: 'zenbpm-multiInstance-inputElement', component: InputElementEntry, isEdited: propertiesPanel.isTextFieldEntryEdited },
        { id: 'zenbpm-multiInstance-outputCollection', component: OutputCollectionEntry, isEdited: propertiesPanel.isTextFieldEntryEdited },
        { id: 'zenbpm-multiInstance-outputElement', component: OutputElementEntry, isEdited: propertiesPanel.isFeelEntryEdited },
        { id: 'zenbpm-multiInstance-completionCondition', component: CompletionConditionEntry, isEdited: propertiesPanel.isFeelEntryEdited },
    ];
}

const IO_ELEMENTS = new Set([
    'bpmn:ServiceTask', 'bpmn:BusinessRuleTask', 'bpmn:SendTask', 'bpmn:ScriptTask',
    'bpmn:UserTask', 'bpmn:SubProcess', 'bpmn:CallActivity',
    'bpmn:EndEvent', 'bpmn:IntermediateCatchEvent', 'bpmn:IntermediateThrowEvent',
]);
const OUTPUT_ONLY_ELEMENTS = new Set([
    'bpmn:StartEvent',
    'bpmn:BoundaryEvent',
]);
/**
 * Input mapping targets that are system-managed and must not appear in the
 * modeller-facing input mapping list. The underlying `zenbpm:Input` is left
 * untouched in the model — it is only hidden from the rendered UI.
 */
const HIDDEN_INPUT_TARGETS = new Set([]);
function supportsInputMapping(element) {
    return IO_ELEMENTS.has(element.type);
}
function supportsOutputMapping(element) {
    return IO_ELEMENTS.has(element.type) || OUTPUT_ONLY_ELEMENTS.has(element.type);
}
// `ParamEntry` is defined at module scope so its function reference never
// changes. See the matching comment in `ExtensionPropertiesProps.ts` — the
// previous `makeParamEntry` factory returned a new function on every render,
// which made Preact remount the input ~600ms after the user started typing
// and dropped keyboard focus.
// Tiny "form" glyph shown next to output-mapping rows that were auto-created
// from a Zen Form field (source === `=<formKey>`). It is purely informative —
// such outputs are never auto-deleted, the badge just tells them apart from
// ones the modeller created by hand.
function FormFieldIcon() {
    return preact.createElement('span', {
        class: 'zenbpm-form-output-icon',
        title: 'Created from Zen Form field',
        style: 'display: inline-flex; align-items: center; margin-left: 4px',
    }, preact.createElement('svg', {
        width: '12', height: '12', viewBox: '0 0 16 16',
        fill: 'none', stroke: 'currentColor', 'stroke-width': '1.4',
        style: 'color: #4d90fe',
    }, preact.createElement('rect', { x: '2.5', y: '2.5', width: '11', height: '11', rx: '1.5' }), preact.createElement('path', { d: 'M5 6h6M5 9h6M5 11.5h4', 'stroke-linecap': 'round' })));
}
function ParamEntry(props) {
    const { element: bpmnElement, param, prop, id, labelKey } = props;
    const commandStack = bpmnJsPropertiesPanel.useService('commandStack');
    const translate = bpmnJsPropertiesPanel.useService('translate');
    const debounce = bpmnJsPropertiesPanel.useService('debounceInput');
    const getValue = () => prop === 'source' ? getFeelValue(param[prop]) : (param[prop] || '');
    const setValue = (value) => commandStack.execute('element.updateModdleProperties', {
        element: bpmnElement,
        moddleElement: param,
        properties: { [prop]: value },
    });
    const label = translate(labelKey);
    return prop === 'source'
        ? propertiesPanel.FeelEntry({ element: bpmnElement, id, label, feel: 'required', getValue, setValue, debounce })
        : propertiesPanel.TextFieldEntry({ element: bpmnElement, id, label, getValue, setValue, debounce });
}
function addParam(element, bo, bpmnFactory, commandStack, paramType, listProp) {
    const commands = [];
    const ioMapping = ensureExtensionElement(element, bo, 'zenbpm:IoMapping', bpmnFactory, commands, { inputParameters: [], outputParameters: [] });
    const newParam = bpmnFactory.create(paramType, { source: '', target: '' });
    newParam.$parent = ioMapping;
    commands.push({ cmd: 'element.updateModdleProperties', context: { element, moddleElement: ioMapping, properties: { [listProp]: [...(ioMapping[listProp] || []), newParam] } } });
    commandStack.execute('properties-panel.multi-command-executor', commands);
}
function removeParam(element, ioMapping, param, listProp, commandStack) {
    const remaining = (ioMapping[listProp] || []).filter((p) => p !== param);
    const otherProp = listProp === 'inputParameters' ? 'outputParameters' : 'inputParameters';
    const otherRemaining = ioMapping[otherProp] || [];
    if (remaining.length > 0 || otherRemaining.length > 0) {
        commandStack.execute('element.updateModdleProperties', {
            element,
            moddleElement: ioMapping,
            properties: { [listProp]: remaining },
        });
        return;
    }
    const extensionElements = element.businessObject.extensionElements;
    const newValues = (extensionElements.values || []).filter((e) => e !== ioMapping);
    if (newValues.length === 0) {
        commandStack.execute('element.updateModdleProperties', {
            element,
            moddleElement: element.businessObject,
            properties: { extensionElements: undefined },
        });
    }
    else {
        commandStack.execute('element.updateModdleProperties', {
            element,
            moddleElement: extensionElements,
            properties: { values: newValues },
        });
    }
}
function createInputMappingGroup(element, injector) {
    if (!supportsInputMapping(element))
        return null;
    const commandStack = injector.get('commandStack');
    const bpmnFactory = injector.get('bpmnFactory');
    const translate = injector.get('translate');
    const eventBus = injector.get('eventBus');
    const bo = element.businessObject;
    const ioMapping = getExtensionElement(bo, 'zenbpm:IoMapping');
    const inputs = ioMapping?.inputParameters || [];
    // Hide system-managed targets (e.g. ZEN_FORM) from the modeller-facing
    // list. The underlying `zenbpm:Input` is left in the model so form data
    // round-trips; only the rendered row is suppressed. We keep the original
    // underlying index in the item id so the `add` callback's `inputs.length`
    // computation stays consistent with the position new params get appended at.
    const items = inputs
        .map((input, index) => {
        if (HIDDEN_INPUT_TARGETS.has(input.target)) {
            return null;
        }
        const id = `${element.id}-zenbpm-input-${index}`;
        return {
            id,
            label: input.target || translate('<empty>'),
            entries: [
                {
                    id: `${id}-source`,
                    component: ParamEntry,
                    isEdited: propertiesPanel.isFeelEntryEdited,
                    // extras consumed by `ParamEntry` (spread into props by CollapsibleEntry):
                    param: input,
                    prop: 'source',
                    labelKey: 'Source expression',
                },
                {
                    id: `${id}-target`,
                    component: ParamEntry,
                    isEdited: propertiesPanel.isTextFieldEntryEdited,
                    param: input,
                    prop: 'target',
                    labelKey: 'Target variable',
                },
            ],
            autoFocusEntry: `${id}-target`,
            remove: () => removeParam(element, ioMapping, input, 'inputParameters', commandStack),
        };
    })
        .filter((item) => item !== null);
    return {
        id: 'zenbpm-ioMapping-inputs',
        label: translate('Input mapping'),
        component: propertiesPanel.ListGroup,
        items,
        add: () => {
            addParam(element, bo, bpmnFactory, commandStack, 'zenbpm:Input', 'inputParameters');
            const newId = `${element.id}-zenbpm-input-${inputs.length}`;
            setTimeout(() => eventBus.fire('propertiesPanel.showEntry', { id: `${newId}-target` }), 0);
        },
    };
}
function createOutputMappingGroup(element, injector) {
    if (!supportsOutputMapping(element))
        return null;
    const commandStack = injector.get('commandStack');
    const bpmnFactory = injector.get('bpmnFactory');
    const translate = injector.get('translate');
    const eventBus = injector.get('eventBus');
    const bo = element.businessObject;
    const ioMapping = getExtensionElement(bo, 'zenbpm:IoMapping');
    const outputs = ioMapping?.outputParameters || [];
    // `source` values produced by the Zen Form auto-sync (one per current form
    // field). Outputs whose source matches get a small form-field badge so the
    // modeller can tell auto-created rows from manual ones. Zen Forms only
    // exist on UserTasks, so never badge outputs of any other element type.
    const formSources = element.type === 'bpmn:UserTask'
        ? new Set(getFormFieldKeys(element).map((k) => `=${k}`))
        : new Set();
    const items = outputs.map((output, index) => {
        const id = `${element.id}-zenbpm-output-${index}`;
        const labelText = output.target || translate('<empty>');
        const isFormConnected = formSources.has(output.source);
        const label = isFormConnected
            ? preact.createElement('span', { style: 'display: inline-flex; align-items: center' }, labelText, preact.createElement(FormFieldIcon, null))
            : labelText;
        return {
            id,
            label,
            entries: [
                {
                    id: `${id}-source`,
                    component: ParamEntry,
                    isEdited: propertiesPanel.isFeelEntryEdited,
                    param: output,
                    prop: 'source',
                    labelKey: 'Source expression',
                },
                {
                    id: `${id}-target`,
                    component: ParamEntry,
                    isEdited: propertiesPanel.isTextFieldEntryEdited,
                    param: output,
                    prop: 'target',
                    labelKey: 'Target variable',
                },
            ],
            autoFocusEntry: `${id}-target`,
            remove: () => removeParam(element, ioMapping, output, 'outputParameters', commandStack),
        };
    });
    return {
        id: 'zenbpm-ioMapping-outputs',
        label: translate('Output mapping'),
        component: propertiesPanel.ListGroup,
        items,
        add: () => {
            addParam(element, bo, bpmnFactory, commandStack, 'zenbpm:Output', 'outputParameters');
            const newId = `${element.id}-zenbpm-output-${outputs.length}`;
            setTimeout(() => eventBus.fire('propertiesPanel.showEntry', { id: `${newId}-target` }), 0);
        },
    };
}

function ConditionExpressionEntry(props) {
    const { element } = props;
    const commandStack = bpmnJsPropertiesPanel.useService('commandStack');
    const bpmnFactory = bpmnJsPropertiesPanel.useService('bpmnFactory');
    const translate = bpmnJsPropertiesPanel.useService('translate');
    const debounce = bpmnJsPropertiesPanel.useService('debounceInput');
    const bo = element.businessObject;
    const getValue = () => getFormalExpressionValue(bo.conditionExpression);
    const setValue = (value) => setFormalExpression(element, bo, 'conditionExpression', value, bpmnFactory, commandStack);
    return propertiesPanel.FeelEntry({
        element,
        id: 'zenbpm-conditionExpression',
        label: translate('Condition expression'),
        feel: 'required',
        getValue,
        setValue,
        debounce,
    });
}
function ConditionExpressionProps(element) {
    if (element.type !== 'bpmn:SequenceFlow')
        return [];
    return [
        { id: 'zenbpm-conditionExpression', component: ConditionExpressionEntry, isEdited: propertiesPanel.isFeelEntryEdited },
    ];
}

const TYPE$1 = 'zenbpm:Subscription';
const ID = 'zenbpm-messageSubscriptionCorrelationKey';
// ─── helpers ─────────────────────────────────────────────────────────────────
/**
 * Return the bpmn:Message associated with the given diagram element, or
 * undefined if the element has no message (and therefore no subscription).
 *
 * ZenBPM only considers the following elements to be message subscribers:
 *   - bpmn:IntermediateCatchEvent (with bpmn:MessageEventDefinition)
 *   - bpmn:BoundaryEvent          (with bpmn:MessageEventDefinition)
 *   - bpmn:StartEvent             (only inside an event sub-process)
 * ReceiveTask / EndEvent / IntermediateThrowEvent are not subscription points.
 */
function getMessage(element) {
    const bo = element.businessObject;
    if (!bo) {
        return undefined;
    }
    const eventDefinitions = bo.eventDefinitions || [];
    for (const def of eventDefinitions) {
        if (def.$type === 'bpmn:MessageEventDefinition') {
            return def.get('messageRef');
        }
    }
    return undefined;
}
/**
 * Eligibility for the subscription correlation key field, derived from how the
 * ZenBPM engine actually consumes the value at runtime:
 *
 *   - bpmn:IntermediateCatchEvent / bpmn:BoundaryEvent   → yes
 *     Engine creates a TokenMessageSubscription that uses the key for matching.
 *
 *   - bpmn:StartEvent inside an event sub-process only   → yes
 *     Engine creates an InstanceMessageSubscription that uses the key.
 *
 *   - bpmn:StartEvent at the process root                → no
 *     Engine creates a DefinitionMessageSubscription that ignores the key.
 *
 *   - bpmn:ReceiveTask                                   → no
 *     Not supported by the ZenBPM engine (deployment error).
 *
 *   - bpmn:EndEvent / bpmn:IntermediateThrowEvent        → no
 *     Throw events are job-based, not subscription-based.
 */
function canHaveSubscriptionCorrelationKey(element) {
    const bo = element.businessObject;
    if (!bo) {
        return false;
    }
    if (bo.$type === 'bpmn:IntermediateCatchEvent' || bo.$type === 'bpmn:BoundaryEvent') {
        return !!getMessage(element);
    }
    if (bo.$type === 'bpmn:StartEvent') {
        const parentBo = element.parent?.businessObject;
        return !!parentBo && parentBo.$type === 'bpmn:SubProcess' && !!parentBo.triggeredByEvent;
    }
    return false;
}
// ─── entry component ────────────────────────────────────────────────────────
function MessageSubscriptionCorrelationKeyEntry(props) {
    const { element } = props;
    const commandStack = bpmnJsPropertiesPanel.useService('commandStack');
    const bpmnFactory = bpmnJsPropertiesPanel.useService('bpmnFactory');
    const translate = bpmnJsPropertiesPanel.useService('translate');
    const debounce = bpmnJsPropertiesPanel.useService('debounceInput');
    // The subscription lives on the referenced bpmn:Message, not on the
    // diagram element itself — this matches the zeebe:Subscription behaviour.
    // `message` can become undefined at render time if the user unlinks the
    // message after the entry is already mounted, so guard every access.
    const message = getMessage(element);
    const getValue = () => message
        ? getFeelValue(getExtensionElement(message, TYPE$1)?.correlationKey)
        : '';
    const setValue = (value) => {
        if (!message) {
            return;
        }
        updateExtensionElementProps(element, message, TYPE$1, { correlationKey: value }, bpmnFactory, commandStack);
    };
    return propertiesPanel.FeelEntry({
        element,
        id: ID,
        label: translate('Subscription correlation key'),
        feel: 'required',
        getValue,
        setValue,
        debounce,
    });
}
// ─── exported entry list ─────────────────────────────────────────────────────
function CorrelationKeyProps(element) {
    if (!canHaveSubscriptionCorrelationKey(element))
        return [];
    if (!getMessage(element))
        return [];
    return [
        { id: ID, component: MessageSubscriptionCorrelationKeyEntry, isEdited: propertiesPanel.isFeelEntryEdited },
    ];
}

/**
 * Property-name convention for Camunda/ZenBPM Modeler UI metadata.
 *
 * Camunda Modeler stores UI-only metadata on BPMN elements via
 * `zeebe:Property` extension elements whose `name` carries a `camundaModeler:`
 * prefix (e.g. `name="camundaModeler:exampleOutputJson"`). The value of such
 * a property is conventionally a JSON blob. We normalise the prefix to
 * `zenbpmModeler:` on import (see `NormalizeNamespace.normalizeZeebeXml`) and
 * use this matcher to decide which extension properties should be edited
 * with JSON validation in the properties panel.
 *
 * The match is intentionally permissive on the vendor prefix so that other
 * `*Modeler:`-flavoured names (e.g. future `bpmnIoModeler:`) can opt in
 * without changing this code.
 */
const MODELER_PROPERTY_NAME_PATTERN = /^[a-zA-Z]+Modeler:/;
/**
 * Returns `true` if `name` follows the `<vendor>Modeler:` convention for
 * Modeler-side metadata, e.g. `camundaModeler:foo`, `zenbpmModeler:foo`.
 */
function isModelerPropertyName(name) {
    if (!name)
        return false;
    return MODELER_PROPERTY_NAME_PATTERN.test(name);
}
/**
 * Validate a string as JSON. Suitable for use as a `validate` prop on a
 * bpmn-io `TextFieldEntry` / `TextAreaEntry` — returns `null` when the value
 * is acceptable (empty *or* parseable JSON) and a human-readable error
 * string otherwise.
 */
function validateJson(value) {
    if (value == null || value.trim() === '') {
        return null;
    }
    try {
        JSON.parse(value);
        return null;
    }
    catch (err) {
        return `Value must be valid JSON (${err && err.message ? err.message : 'parse error'})`;
    }
}
const MAX_INT32 = 2147483647;
const MAX_INT64 = '9223372036854775807';
/**
 * Validate retries written as a literal. The engine reads them as a decimal
 * integer with an optional sign, and takes none below zero or above what 32
 * bits hold.
 */
function validateRetriesLiteral(value) {
    const trimmed = value.trim();
    if (!/^[+-]?\d+$/.test(trimmed) || Number(trimmed) < 0 || Number(trimmed) > MAX_INT32) {
        return { template: 'Enter a whole number from 0 to {max}', replacements: { max: MAX_INT32 } };
    }
    return null;
}
// One duration of a retry backoff as the engine reads it: whole numbers, the
// units in this order, the time units behind a `T`. Years and months parse,
// so that they can be refused with a reason of their own.
const BACKOFF_DURATION = /^P(?:(\d+)Y)?(?:(\d+)M)?(?:\d+W)?(?:\d+D)?(?:T(?:\d+H)?(?:\d+M)?(?:\d+S)?)?$/;
/** Whether the engine can read the digits as a number, which it holds in 64 bits. */
function fitsInto64Bits(digits) {
    const significant = digits.replace(/^0+/, '');
    return significant.length < MAX_INT64.length || (significant.length === MAX_INT64.length && significant <= MAX_INT64);
}
/**
 * Validate a retry backoff written as a literal. The engine reads it as one
 * ISO-8601 duration or several separated by commas, one for each failure,
 * and refuses a deployment with one it cannot read.
 */
function validateRetryBackoffLiteral(value) {
    for (const entry of value.split(',')) {
        const duration = entry.trim();
        const parts = BACKOFF_DURATION.exec(duration);
        if (!parts || duration === 'P' || duration.endsWith('T')) {
            return { template: 'Enter an ISO-8601 duration such as PT10S, or several separated by commas' };
        }
        if (!(duration.match(/\d+/g) ?? []).every(fitsInto64Bits)) {
            return { template: 'Enter smaller numbers: the engine reads none above {max}', replacements: { max: MAX_INT64 } };
        }
        if (Number(parts[1] ?? 0) !== 0 || Number(parts[2] ?? 0) !== 0) {
            return { template: 'Enter the retry backoff in weeks, days, hours, minutes or seconds: the length of a year or a month depends on the date' };
        }
    }
    return null;
}

const TYPE_PROPERTIES$1 = 'zenbpm:Properties';
const TYPE_PROPERTY$1 = 'zenbpm:Property';
const MODELER_PREFIX = 'zenbpmModeler:';
/**
 * Known example-data properties lifted out of the generic
 * "Extension properties" list and exposed as dedicated, JSON-validated
 * entries in the "Example data" group.
 *
 * Each entry is always rendered (even if the moddle property is absent) so
 * the modeller can both inspect existing data and add new data by typing
 * a value. Clearing the field removes the moddle property.
 */
const EXAMPLE_DATA_PROPERTIES = [
    { propertyName: 'exampleOutputJson', label: 'Example output' },
];
/**
 * Returns `true` if `name` (a moddle `zenbpm:Property.name` value) is a
 * known example-data property. Used by `ExtensionPropertiesGroup` to hide
 * these properties from the generic Extension properties list.
 */
function isExampleDataPropertyName(name) {
    if (!name)
        return false;
    const colonIdx = name.indexOf(':');
    if (colonIdx < 0)
        return false;
    const localName = name.slice(colonIdx + 1);
    return EXAMPLE_DATA_PROPERTIES.some((p) => p.propertyName === localName);
}
// ─── moddle accessors / mutators ────────────────────────────────────────────
function findModelerProperty(element, propertyName) {
    const fullName = MODELER_PREFIX + propertyName;
    const container = getExtensionElement(element.businessObject, TYPE_PROPERTIES$1);
    if (!container)
        return null;
    return (container.get('properties') || []).find((p) => p.get('name') === fullName) || null;
}
function upsertModelerProperty(element, bpmnFactory, commandStack, propertyName, value) {
    const bo = element.businessObject;
    const commands = [];
    // (1) ensure bpmn:ExtensionElements and the zenbpm:Properties container exist
    const container = ensureExtensionElement(element, bo, TYPE_PROPERTIES$1, bpmnFactory, commands, { properties: [] });
    // (2) update existing or create new
    const fullName = MODELER_PREFIX + propertyName;
    const existing = (container.get('properties') || []).find((p) => p.get('name') === fullName);
    if (existing) {
        commands.push({
            cmd: 'element.updateModdleProperties',
            context: { element, moddleElement: existing, properties: { value } },
        });
    }
    else {
        const created = bpmnFactory.create(TYPE_PROPERTY$1, { name: fullName, value });
        created.$parent = container;
        commands.push({
            cmd: 'element.updateModdleProperties',
            context: {
                element,
                moddleElement: container,
                properties: { properties: [...(container.get('properties') || []), created] },
            },
        });
    }
    commandStack.execute('properties-panel.multi-command-executor', commands);
}
function clearModelerProperty(element, commandStack, propertyName) {
    const bo = element.businessObject;
    const extensionElements = bo.extensionElements;
    if (!extensionElements)
        return;
    const container = (extensionElements.values || []).find((e) => e.$instanceOf(TYPE_PROPERTIES$1));
    if (!container)
        return;
    const fullName = MODELER_PREFIX + propertyName;
    const existing = (container.get('properties') || []).find((p) => p.get('name') === fullName);
    if (!existing)
        return;
    const remaining = (container.get('properties') || []).filter((p) => p !== existing);
    if (remaining.length) {
        commandStack.execute('element.updateModdleProperties', {
            element,
            moddleElement: container,
            properties: { properties: remaining },
        });
        return;
    }
    // last one — drop the whole `zenbpm:Properties` container.
    // `removeExtensionElement` also clears a now-empty <bpmn:ExtensionElements>
    // container, which the previous inline filter would leave behind as dirty XML.
    removeExtensionElement(element, bo, TYPE_PROPERTIES$1, commandStack);
}
// ─── per-row component (stable identity across re-renders) ─────────────────
function ExampleDataEntry(props) {
    const { element, propertyName, id } = props;
    const commandStack = bpmnJsPropertiesPanel.useService('commandStack');
    const bpmnFactory = bpmnJsPropertiesPanel.useService('bpmnFactory');
    const translate = bpmnJsPropertiesPanel.useService('translate');
    const debounce = bpmnJsPropertiesPanel.useService('debounceInput');
    const moddleProperty = findModelerProperty(element, propertyName);
    const currentLabel = (EXAMPLE_DATA_PROPERTIES.find((p) => p.propertyName === propertyName) || {}).label || propertyName;
    const getValue = () => (moddleProperty ? (moddleProperty.get('value') || '') : '');
    const setValue = (value) => {
        if (value && value.trim() !== '') {
            upsertModelerProperty(element, bpmnFactory, commandStack, propertyName, value);
        }
        else if (moddleProperty) {
            clearModelerProperty(element, commandStack, propertyName);
        }
    };
    return propertiesPanel.TextAreaEntry({
        element,
        id,
        label: translate(currentLabel),
        getValue,
        setValue,
        debounce,
        isEdited: propertiesPanel.isTextAreaEntryEdited,
        validate: validateJson,
    });
}
// ─── entry descriptor factory (consumed by the provider's Group) ───────────
function ExampleDataProps(element) {
    if (!element || !element.businessObject)
        return [];
    return EXAMPLE_DATA_PROPERTIES.map(({ propertyName }) => ({
        id: `zenbpm-exampleData-${propertyName}`,
        component: ExampleDataEntry,
        isEdited: propertiesPanel.isTextAreaEntryEdited,
        // extras consumed by `ExampleDataEntry` (spread into props by CollapsibleEntry):
        element,
        propertyName,
    }));
}

const TYPE_PROPERTIES = 'zenbpm:Properties';
const TYPE_PROPERTY = 'zenbpm:Property';
// ─── accessors ───────────────────────────────────────────────────────────────
function getProperties(element) {
    return getExtensionElement(element.businessObject, TYPE_PROPERTIES);
}
function getPropertiesList(element) {
    const properties = getProperties(element);
    return properties ? (properties.get('properties') || []) : [];
}
// ─── per-row component (stable identity across re-renders) ──────────────────
//
// `PropertyEntry` is defined at module scope so its function reference never
// changes. The bpmn-io properties-panel re-renders the whole group on every
// `elements.changed` event (fired by the debounced commit ~600ms after the
// user stops typing), and Preact's keyed reconciler unmounts/remounts a row
// whose `type` changed — which previously made the input lose focus while
// typing. An earlier version of this code used a `makePropertyEntry` factory
// that returned a brand-new function on every render, causing exactly that
// remount. Routing the moddle element and the edited field through the
// entry descriptor (which `CollapsibleEntry` spreads into the component's
// props) keeps the component identity stable and preserves focus.
function PropertyEntry(props) {
    const { element: bpmnElement, property, field, id } = props;
    const commandStack = bpmnJsPropertiesPanel.useService('commandStack');
    const translate = bpmnJsPropertiesPanel.useService('translate');
    const debounce = bpmnJsPropertiesPanel.useService('debounceInput');
    const getValue = () => (property.get(field) || '');
    const setValue = (value) => commandStack.execute('element.updateModdleProperties', {
        element: bpmnElement,
        moddleElement: property,
        properties: { [field]: value },
    });
    const label = translate(field === 'name' ? 'Name' : 'Value');
    // For the value of a `*Modeler:*` property we switch to a multi-line
    // textarea and JSON-validate the input. The name field stays a single-line
    // text input — names are short identifiers, not JSON blobs.
    if (field === 'value' && isModelerPropertyName(property.get('name'))) {
        return propertiesPanel.TextAreaEntry({
            element: property,
            id,
            label,
            getValue,
            setValue,
            debounce,
            isEdited: propertiesPanel.isTextAreaEntryEdited,
            validate: validateJson,
        });
    }
    return propertiesPanel.TextFieldEntry({
        element: property,
        id,
        label,
        getValue,
        setValue,
        debounce,
        isEdited: propertiesPanel.isTextFieldEntryEdited,
    });
}
// ─── add / remove ────────────────────────────────────────────────────────────
function addProperty(element, bpmnFactory, commandStack, eventBus, currentCount) {
    const bo = element.businessObject;
    const commands = [];
    // (1) ensure bpmn:ExtensionElements and the zenbpm:Properties container (re-use if present)
    const properties = ensureExtensionElement(element, bo, TYPE_PROPERTIES, bpmnFactory, commands, { properties: [] });
    // (2) create the new zenbpm:Property and append it to the container's `properties` list
    const created = bpmnFactory.create(TYPE_PROPERTY, { name: '', value: '' });
    created.$parent = properties;
    commands.push({
        cmd: 'element.updateModdleProperties',
        context: {
            element,
            moddleElement: properties,
            properties: { properties: [...(properties.get('properties') || []), created] },
        },
    });
    commandStack.execute('properties-panel.multi-command-executor', commands);
    const newId = `${element.id}-zenbpm-extensionProperty-${currentCount}`;
    setTimeout(() => eventBus.fire('propertiesPanel.showEntry', { id: `${newId}-name` }), 0);
}
function removeProperty(element, property, commandStack) {
    const properties = getProperties(element);
    if (!properties)
        return;
    const remaining = (properties.get('properties') || []).filter((p) => p !== property);
    if (remaining.length) {
        commandStack.execute('element.updateModdleProperties', {
            element,
            moddleElement: properties,
            properties: { properties: remaining },
        });
    }
    else {
        // last one removed → drop the whole `zenbpm:Properties` container too.
        // `removeExtensionElement` also removes an now-empty <bpmn:ExtensionElements>
        // container, which the previous inline filter would have left behind as dirty XML.
        removeExtensionElement(element, element.businessObject, TYPE_PROPERTIES, commandStack);
    }
}
// ─── exported group factory ──────────────────────────────────────────────────
function ExtensionPropertiesGroup(element, injector) {
    const commandStack = injector.get('commandStack');
    const bpmnFactory = injector.get('bpmnFactory');
    const translate = injector.get('translate');
    const eventBus = injector.get('eventBus');
    const list = getPropertiesList(element);
    // Example-data properties (e.g. `zenbpmModeler:exampleOutputJson`) are
    // surfaced in the dedicated "Example data" group instead, so they must
    // not appear here.
    const visibleList = list.filter((p) => !isExampleDataPropertyName(p.get('name')));
    // Hide example-data properties from this list but keep the underlying
    // (unfiltered) index in the item id, so the `add` callback's `list.length`
    // computation stays consistent with the position new properties get appended
    // at — see IoMappingProps.ts for the same pattern.
    const items = visibleList.map((property) => {
        const index = list.indexOf(property);
        const id = `${element.id}-zenbpm-extensionProperty-${index}`;
        return {
            id,
            label: property.get('name') || translate('<empty>'),
            entries: [
                {
                    id: `${id}-name`,
                    component: PropertyEntry,
                    isEdited: propertiesPanel.isTextFieldEntryEdited,
                    // extras consumed by `PropertyEntry` (spread into props by CollapsibleEntry):
                    property,
                    field: 'name',
                },
                {
                    id: `${id}-value`,
                    component: PropertyEntry,
                    isEdited: propertiesPanel.isTextFieldEntryEdited,
                    property,
                    field: 'value',
                },
            ],
            autoFocusEntry: `${id}-name`,
            remove: () => removeProperty(element, property, commandStack),
        };
    });
    return {
        id: 'zenbpm-extensionProperties',
        label: translate('Extension properties'),
        component: propertiesPanel.ListGroup,
        items,
        add: () => addProperty(element, bpmnFactory, commandStack, eventBus, list.length),
    };
}

const TYPE = 'zenbpm:In';
const OVERRIDE_ID = 'zenbpm-businessKey-override';
const EXPRESSION_ID = 'zenbpm-businessKey-expression';
function getBusinessKeyInput(element) {
    return getExtensionElement(element.businessObject, TYPE);
}
function hasBusinessKeyOverride(element) {
    return getBusinessKeyInput(element)?.businessKey !== undefined;
}
function OverrideBusinessKeyEntry(props) {
    const { element } = props;
    const commandStack = bpmnJsPropertiesPanel.useService('commandStack');
    const bpmnFactory = bpmnJsPropertiesPanel.useService('bpmnFactory');
    const translate = bpmnJsPropertiesPanel.useService('translate');
    const businessObject = element.businessObject;
    const getValue = () => hasBusinessKeyOverride(element);
    const setValue = (value) => {
        if (value) {
            updateExtensionElementProps(element, businessObject, TYPE, { businessKey: '' }, bpmnFactory, commandStack);
        }
        else {
            removeExtensionElement(element, businessObject, TYPE, commandStack);
        }
    };
    return propertiesPanel.CheckboxEntry({
        element,
        id: OVERRIDE_ID,
        label: translate('Override business key'),
        getValue,
        setValue,
    });
}
function BusinessKeyExpressionEntry(props) {
    const { element } = props;
    const commandStack = bpmnJsPropertiesPanel.useService('commandStack');
    const bpmnFactory = bpmnJsPropertiesPanel.useService('bpmnFactory');
    const translate = bpmnJsPropertiesPanel.useService('translate');
    const debounce = bpmnJsPropertiesPanel.useService('debounceInput');
    const businessObject = element.businessObject;
    if (!hasBusinessKeyOverride(element)) {
        return null;
    }
    const getValue = () => getBusinessKeyInput(element)?.businessKey ?? '';
    const setValue = (value) => {
        if (!hasBusinessKeyOverride(element)) {
            return;
        }
        updateExtensionElementProps(element, businessObject, TYPE, { businessKey: value ?? '' }, bpmnFactory, commandStack);
    };
    return preact.createElement(propertiesPanel.FeelEntry, {
        element,
        id: EXPRESSION_ID,
        label: translate('Business key expression'),
        description: translate('Example: userId + "-" + orderId. Invalid expressions or non-string results create an incident.'),
        feel: 'required',
        getValue,
        setValue,
        debounce,
    });
}
function BusinessKeyProps(element) {
    return [
        {
            id: OVERRIDE_ID,
            component: OverrideBusinessKeyEntry,
            isEdited: propertiesPanel.isCheckboxEntryEdited,
        },
        {
            id: EXPRESSION_ID,
            component: BusinessKeyExpressionEntry,
            isEdited: propertiesPanel.isFeelEntryEdited,
        },
    ];
}

const CONTAINER_TYPE = 'zenbpm:ExecutionListeners';
const LISTENER_TYPE = 'zenbpm:ExecutionListener';
const START_EVENT_TYPE = 'start';
const END_EVENT_TYPE = 'end';
// An element whose own work is one job runs listeners before that job
// (`start`) and after it (`end`).
const EVENT_TYPES_OF_A_JOB_ELEMENT = [START_EVENT_TYPE, END_EVENT_TYPE];
// A start event does no work a listener could run before, so it takes `end`
// listeners only: their jobs hold the token at the event.
const EVENT_TYPES_OF_A_START_EVENT = [END_EVENT_TYPE];
const TASKS_WHOSE_WORK_IS_ALWAYS_ONE_JOB = new Set([
    'bpmn:ServiceTask',
    'bpmn:SendTask',
    'bpmn:UserTask',
]);
// ─── where the engine runs listeners ─────────────────────────────────────────
/**
 * The business object whose listeners the panel shows for the element. A pool
 * shows the listeners of its process, which is where the model carries them.
 */
function listenerOwnerOf(element) {
    const bo = element.businessObject;
    return element.type === 'bpmn:Participant' && bo?.processRef ? bo.processRef : bo;
}
function isProcess(element) {
    return listenerOwnerOf(element)?.$type === 'bpmn:Process';
}
/**
 * How the engine takes a business rule task: one which names a decision calls
 * it, whatever else it carries; otherwise one whose task definition names a
 * job type is done by a job worker; any other is done by nobody. The panel's
 * Implementation entry, which goes by the mere presence of a task definition,
 * is no measure for where listeners run.
 */
function workOfABusinessRuleTask(bo) {
    if (getExtensionElement(bo, 'zenbpm:CalledDecision')?.decisionId)
        return 'decision';
    const taskDefinition = getExtensionElement(bo, 'zenbpm:TaskDefinition');
    if (taskDefinition?.type)
        return 'jobWorker';
    return taskDefinition ? 'jobWorkerWithoutType' : 'none';
}
/**
 * The event types of the listeners the engine would run on the element if it
 * were no multi-instance activity, and none where it runs no listener.
 */
function listenerEventTypesOfTheElementAlone(element) {
    if (element.type === 'bpmn:StartEvent') {
        // In a collaboration the start event's parent is still the participant's process.
        return element.businessObject?.$parent?.$type === 'bpmn:Process' ? EVENT_TYPES_OF_A_START_EVENT : [];
    }
    if (TASKS_WHOSE_WORK_IS_ALWAYS_ONE_JOB.has(element.type))
        return EVENT_TYPES_OF_A_JOB_ELEMENT;
    if (element.type === 'bpmn:BusinessRuleTask' && workOfABusinessRuleTask(element.businessObject) === 'jobWorker') {
        return EVENT_TYPES_OF_A_JOB_ELEMENT;
    }
    if (isMessageThrowEvent(element))
        return EVENT_TYPES_OF_A_JOB_ELEMENT;
    return [];
}
/**
 * The event types of the listeners the engine runs on the element, and none
 * where it runs no listener. This is the one table the panel follows, as the
 * engine follows one: `start` and `end` on an element whose own work is one
 * job (a service, send or user task, a business rule task done by a job
 * worker, a message intermediate throw event), none of them where the
 * activity is multi-instance, and `end` on a start event directly under the
 * process. The engine refuses a listener anywhere else at deployment, and
 * ignores one on the process itself.
 */
function listenerEventTypesRunOn(element) {
    if (isProcess(element))
        return [];
    if (getMultiInstanceLoopCharacteristics(element))
        return [];
    return listenerEventTypesOfTheElementAlone(element);
}
/** The containers of listeners the business object carries, in the order of the model. */
function listenerContainersOf(bo) {
    return (bo?.extensionElements?.values || []).filter((value) => value.$instanceOf(CONTAINER_TYPE));
}
/**
 * Every execution listener of the business object, whatever its event type,
 * in the order of the model. A model may spread them over several
 * `executionListeners` elements; the engine reads all of them as one list.
 */
function getListeners(bo) {
    return listenerContainersOf(bo).flatMap((container) => container.listeners || []);
}
/** The name of an extension element as the XML writes it, without its prefix: `taskListeners` for `zenbpm:TaskListeners`. */
function xmlNameOf(extensionElement) {
    const name = (extensionElement.$type ?? '').split(':').pop();
    return name.charAt(0).toLowerCase() + name.slice(1);
}
/**
 * The listeners of the business object which the engine reads nowhere, in
 * the order of the model: every task listener, and an execution listener
 * directly in the extension elements, outside an `executionListeners`
 * element, which is where Camunda 7 writes one. The engine refuses a model
 * with any of them, but for such an execution listener on the process, which
 * it ignores. As the engine, this goes by the name of the XML element,
 * whatever its prefix.
 */
function listenersNotReadOf(bo) {
    return (bo?.extensionElements?.values || []).flatMap((value) => {
        switch (xmlNameOf(value)) {
            case 'taskListeners':
                return (value.listeners || []).map((listener) => ({ listener, container: value, isTaskListener: true }));
            case 'taskListener':
                return [{ listener: value, isTaskListener: true }];
            case 'executionListener':
                return [{ listener: value, isTaskListener: false }];
            default:
                return [];
        }
    });
}
/**
 * The retry backoff of a listener, which the engine reads. The panel offers
 * none to enter, but a model can carry one, as an attribute the moddle
 * descriptor may not declare.
 */
function retryBackoffOf(listener) {
    return listener.get('retryBackoff');
}
// ─── validation ──────────────────────────────────────────────────────────────
/**
 * The engine takes `type`, `retries` and `retryBackoff` of a listener as
 * literals only, so that creating its job can never fail on an expression.
 */
function isExpression(value) {
    return value.trim().startsWith('=');
}
// The engine neither runs nor refuses a listener on the process itself, so
// one there is shown with this note and without a reason to correct it: a
// model with it is deployed as one without.
const NOTE_ON_A_LISTENER_OF_THE_PROCESS = 'The engine runs no listener on the process itself and ignores this one. It can be removed.';
/**
 * Why the engine runs no listener on the element, which is not the process,
 * with what to do about it.
 */
function whyNoListenerRunsOn(element) {
    if (listenerEventTypesOfTheElementAlone(element).length > 0) {
        return { template: 'Remove this listener or the multi-instance marker: the engine runs no listener on a multi-instance activity' };
    }
    if (element.type === 'bpmn:StartEvent') {
        return { template: 'Remove this listener: the engine runs a listener on a start event only directly under the process' };
    }
    if (element.type === 'bpmn:BusinessRuleTask') {
        return whyNoListenerRunsOnTheBusinessRuleTask(element.businessObject);
    }
    return { template: 'Remove this listener: the engine runs listeners only on service, send and user tasks, job worker business rule tasks, message throw events and start events of the process' };
}
function whyNoListenerRunsOnTheBusinessRuleTask(bo) {
    const work = workOfABusinessRuleTask(bo);
    if (work === 'jobWorkerWithoutType') {
        return { template: 'Enter the Type of the task definition: the engine runs listeners on a business rule task only once a job worker does it' };
    }
    if (work === 'decision' && getExtensionElement(bo, 'zenbpm:TaskDefinition')) {
        // Both implementations at once come from an imported model only: the
        // Implementation entry reads Job worker, but the engine calls the decision.
        return { template: 'Remove this listener or the called decision of the task: the engine calls the decision a business rule task names, and runs no listener there' };
    }
    return { template: 'Remove this listener or choose the Job worker implementation: the engine runs no listener on a business rule task which calls a decision' };
}
/**
 * Why the engine refuses the listener where it sits, or null, in the order
 * the engine checks it. A listener the panel would not create is still shown
 * with this reason, so that one imported or moved there can be seen and
 * removed.
 */
function validateListenerPlacement(element, eventType) {
    if (isProcess(element))
        return null;
    const eventTypes = listenerEventTypesRunOn(element);
    if (eventTypes.length === 0) {
        return whyNoListenerRunsOn(element);
    }
    if (!eventTypes.includes(eventType)) {
        return eventTypes.includes(START_EVENT_TYPE)
            ? { template: 'Choose Start or End: the engine runs no listener of another event type' }
            : { template: 'Choose End: a start event takes only end listeners' };
    }
    // The engine follows the `outgoing` references of the element, which the
    // modeler keeps in step with the sequence flows it draws. A model from
    // elsewhere can come with a flow its source does not name: drawn as every
    // other, and still none to the engine.
    if ((element.businessObject.get('outgoing') || []).length === 0) {
        return (element.outgoing || []).some((connection) => connection.type === 'bpmn:SequenceFlow')
            ? { template: 'Draw the outgoing sequence flow again: the model does not name it as outgoing of this element, which is what the engine follows' }
            : { template: 'Connect an outgoing sequence flow: the token could not leave the element once the listener\'s job is completed' };
    }
    return null;
}
/**
 * Why the engine refuses a model with the listener it reads nowhere, or null
 * for the one it ignores: an execution listener on the process.
 */
function whyTheEngineRefuses(element, { isTaskListener }) {
    if (isTaskListener) {
        return { template: 'Remove this listener: the engine runs no task listener' };
    }
    if (isProcess(element))
        return null;
    return { template: 'Remove this listener: the engine refuses an execution listener outside an executionListeners element' };
}
/**
 * Whether another listener of the element has the same event type and the
 * same job type. The engine compares the job types without surrounding
 * whitespace, which a worker could not tell apart.
 */
function sharesEventTypeAndType(listener, type, listeners) {
    return listeners.some((other) => other !== listener && other.eventType === listener.eventType && (other.type ?? '').trim() === type.trim());
}
/**
 * What the validation finds in an attribute of a listener of the element,
 * and nothing where the engine runs no listener: there the one thing to say
 * is that it does not run, beside which "Enter the job type" would ask for
 * the opposite of "Remove this listener". The attributes are checked once
 * the engine runs the listener.
 */
function validateAttribute(element, validation) {
    return listenerEventTypesRunOn(element).length > 0 ? validation() : null;
}
function validateListenerType(value, listener, listeners) {
    if (!value || value.trim() === '') {
        return { template: 'Enter the job type of the listener' };
    }
    if (isExpression(value)) {
        return { template: 'Enter the job type as a literal: a listener takes no FEEL expression' };
    }
    if (sharesEventTypeAndType(listener, value, listeners)) {
        return { template: 'Enter another job type: two listeners of one event type need different types' };
    }
    return null;
}
/** The retries of a listener: empty for the engine's default, or a literal the engine reads. */
function validateListenerRetries(value) {
    const trimmed = (value ?? '').trim();
    if (trimmed === '')
        return null;
    if (isExpression(trimmed)) {
        return { template: 'Enter the retries as a literal: a listener takes no FEEL expression' };
    }
    return validateRetriesLiteral(trimmed);
}
/** The retry backoff of a listener: empty for the engine's default, or a literal the engine reads. */
function validateListenerRetryBackoff(value) {
    if (!value || value.trim() === '')
        return null;
    if (isExpression(value)) {
        return { template: 'Enter the retry backoff as a literal: a listener takes no FEEL expression' };
    }
    return validateRetryBackoffLiteral(value);
}
function translated(translate, message) {
    return message ? translate(message.template, message.replacements) : null;
}
/**
 * How the list names a listener the engine reads nowhere. One of another
 * engine names its code where a listener of this engine names its job type.
 */
function labelOfAListenerNotRead(translate, { listener, isTaskListener }) {
    const type = listener.type || listener.class || listener.delegateExpression || listener.expression || translate('<no type>');
    return isTaskListener
        ? translate('Task listener "{eventType}": {type}', { eventType: listener.eventType ?? listener.event ?? '', type })
        : translate('Listener outside executionListeners: {type}', { type });
}
/**
 * The event type as the panel words it. One the engine does not know is shown
 * as the model writes it, in quotes: the engine compares the event type as it
 * is written, so an `End` of the model is another than the End it runs.
 */
function eventTypeLabel(translate, eventType) {
    if (eventType === START_EVENT_TYPE)
        return translate('Start');
    if (eventType === END_EVENT_TYPE)
        return translate('End');
    return eventType ? translate('"{eventType}"', { eventType }) : translate('<none>');
}
/**
 * The label of a list item, marked where its listener is flagged. The reason
 * shows only in an open item, and a group opens with its items closed, so the
 * label is what tells the flagged listener from the others.
 */
function itemLabel(translate, label, isFlagged) {
    return isFlagged ? translate('⚠ {label}', { label }) : label;
}
// ─── commands ────────────────────────────────────────────────────────────────
/**
 * Give the element one more listener of the event type, behind the ones it
 * has and without a job type yet, creating the extension elements and the
 * listeners container where they are missing, in one undoable step. The
 * engine runs listeners in the order of the model, so where a model spreads
 * them over several containers, the new one goes into the last.
 */
function addListener(element, eventType, bpmnFactory, commandStack) {
    const bo = listenerOwnerOf(element);
    const commands = [];
    const container = listenerContainersOf(bo).pop() ?? createListenerContainer(element, bo, bpmnFactory, commands);
    const listener = bpmnFactory.create(LISTENER_TYPE, { eventType });
    listener.$parent = container;
    commands.push({
        cmd: 'element.updateModdleProperties',
        context: {
            element,
            moddleElement: container,
            properties: { listeners: [...(container.listeners || []), listener] },
        },
    });
    commandStack.execute('properties-panel.multi-command-executor', commands);
}
function createListenerContainer(element, bo, bpmnFactory, commands) {
    const extensionElements = ensureExtensionElements(element, bo, bpmnFactory, commands);
    const container = bpmnFactory.create(CONTAINER_TYPE, { listeners: [] });
    container.$parent = extensionElements;
    commands.push({
        cmd: 'element.updateModdleProperties',
        context: {
            element,
            moddleElement: extensionElements,
            properties: { values: [...(extensionElements.values || []), container] },
        },
    });
    return container;
}
/**
 * Remove one listener from the container it sits in. A container left without
 * listeners is removed as well, so that no empty `executionListeners` stays
 * in the XML; the other containers of the element keep their listeners.
 */
function removeListener(element, listener, commandStack) {
    const bo = listenerOwnerOf(element);
    const container = listenerContainersOf(bo).find((candidate) => (candidate.listeners || []).includes(listener));
    if (container)
        removeFromContainer(element, bo, container, listener, commandStack);
}
/** Remove a listener the engine reads nowhere, and the `taskListeners` element it was the last of. */
function removeListenerNotRead(element, { listener, container }, commandStack) {
    const bo = listenerOwnerOf(element);
    if (container) {
        removeFromContainer(element, bo, container, listener, commandStack);
    }
    else {
        removeExtensionValue(element, bo, listener, commandStack);
    }
}
function removeFromContainer(element, bo, container, listener, commandStack) {
    const remaining = container.listeners.filter((value) => value !== listener);
    if (remaining.length === 0) {
        removeExtensionValue(element, bo, container, commandStack);
        return;
    }
    commandStack.execute('element.updateModdleProperties', {
        element,
        moddleElement: container,
        properties: { listeners: remaining },
    });
}
function updateListener(element, listener, properties, commandStack) {
    commandStack.execute('element.updateModdleProperties', { element, moddleElement: listener, properties });
}
// ─── entry components ────────────────────────────────────────────────────────
// Defined at module scope, so that their function references never change and
// Preact does not remount an input while the user types in it.
function EventTypeEntry(props) {
    const { element, id, listener } = props;
    const commandStack = bpmnJsPropertiesPanel.useService('commandStack');
    const translate = bpmnJsPropertiesPanel.useService('translate');
    // An event type the engine does not run on the element, such as one of
    // another engine's model, keeps its value as an option, so that the field
    // shows what is there.
    const getOptions = () => {
        const eventTypes = listenerEventTypesRunOn(element);
        const options = eventTypes.map((eventType) => ({ value: eventType, label: eventTypeLabel(translate, eventType) }));
        if (!eventTypes.includes(listener.eventType)) {
            options.push({ value: listener.eventType ?? '', label: eventTypeLabel(translate, listener.eventType) });
        }
        return options;
    };
    return propertiesPanel.SelectEntry({
        element,
        id,
        label: translate('Event type'),
        getValue: () => listener.eventType ?? '',
        setValue: (value) => updateListener(element, listener, { eventType: value || undefined }, commandStack),
        getOptions,
        description: isProcess(element) ? translate(NOTE_ON_A_LISTENER_OF_THE_PROCESS) : undefined,
        validate: (value) => translated(translate, validateListenerPlacement(element, value)),
    });
}
/** When a worker completes the job of the listener, by its event type. */
function typeDescription(translate, eventType) {
    if (eventType === START_EVENT_TYPE) {
        return translate('Job type of the listener. A worker completes the job before the element\'s own work starts.');
    }
    if (eventType === END_EVENT_TYPE) {
        return translate('Job type of the listener. A worker completes the job before the token leaves the element.');
    }
    return translate('Job type of the listener.');
}
// A text entry reads an empty field as no value. An attribute a model carries
// empty is therefore read as no value too, or leaving its field untouched
// would count as a change and rewrite the model.
function TypeEntry(props) {
    const { element, id, listener, listeners } = props;
    const commandStack = bpmnJsPropertiesPanel.useService('commandStack');
    const translate = bpmnJsPropertiesPanel.useService('translate');
    const debounce = bpmnJsPropertiesPanel.useService('debounceInput');
    // Clearing the type keeps the listener with its other attributes, so that
    // typing a new type afterwards loses nothing; the listener is removed with
    // the delete button of its list item.
    return propertiesPanel.TextFieldEntry({
        element,
        id,
        label: translate('Type'),
        description: typeDescription(translate, listener.eventType),
        getValue: () => listener.type || undefined,
        setValue: (value) => updateListener(element, listener, { type: value || undefined }, commandStack),
        validate: (value) => translated(translate, validateAttribute(element, () => validateListenerType(value, listener, listeners))),
        debounce,
    });
}
function RetriesEntry(props) {
    const { element, id, listener } = props;
    const commandStack = bpmnJsPropertiesPanel.useService('commandStack');
    const translate = bpmnJsPropertiesPanel.useService('translate');
    const debounce = bpmnJsPropertiesPanel.useService('debounceInput');
    return propertiesPanel.TextFieldEntry({
        element,
        id,
        label: translate('Retries'),
        description: translate('Optional; the engine default when empty. The engine lowers a number above its configured maximum to that maximum.'),
        getValue: () => listener.retries || undefined,
        setValue: (value) => updateListener(element, listener, { retries: value && value.trim() !== '' ? value : undefined }, commandStack),
        validate: (value) => translated(translate, validateAttribute(element, () => validateListenerRetries(value))),
        debounce,
    });
}
function RetryBackoffEntry(props) {
    const { element, id, listener } = props;
    const commandStack = bpmnJsPropertiesPanel.useService('commandStack');
    const translate = bpmnJsPropertiesPanel.useService('translate');
    const debounce = bpmnJsPropertiesPanel.useService('debounceInput');
    return propertiesPanel.TextFieldEntry({
        element,
        id,
        label: translate('Retry backoff'),
        description: translate('ISO-8601 duration such as PT10S, or several separated by commas, one for each failure. The engine default when empty.'),
        getValue: () => retryBackoffOf(listener) || undefined,
        setValue: (value) => updateListener(element, listener, { retryBackoff: value && value.trim() !== '' ? value : undefined }, commandStack),
        validate: (value) => translated(translate, validateAttribute(element, () => validateListenerRetryBackoff(value))),
        debounce,
    });
}
/**
 * The one entry of a listener the engine reads nowhere: why the engine
 * refuses the model with it, or that the engine ignores it. Such a listener
 * has nothing to edit which would make the engine read it, so it is shown to
 * be removed.
 */
function ListenerNotReadEntry(props) {
    const { id, reason, note } = props;
    return preact.createElement('div', { class: reason ? 'bio-properties-panel-entry has-error' : 'bio-properties-panel-entry', 'data-entry-id': id }, reason
        ? preact.createElement('div', { class: 'bio-properties-panel-error' }, reason)
        : preact.createElement('div', { class: 'bio-properties-panel-description' }, note));
}
// The panel offers no retry backoff to enter. A listener which came with one
// shows it, so that one the engine refuses can be seen, corrected or cleared;
// its field stays while it is being edited, an emptied one included.
const listenersWhichCameWithARetryBackoff = new WeakSet();
/** Called for every listener the group lists, so that one seen with a retry backoff is known from then on. */
function rememberARetryBackoffOf(listener) {
    if (retryBackoffOf(listener) !== undefined)
        listenersWhichCameWithARetryBackoff.add(listener);
}
function cameWithARetryBackoff(listener) {
    return listenersWhichCameWithARetryBackoff.has(listener);
}
// ─── group ───────────────────────────────────────────────────────────────────
const EXECUTION_LISTENER_GROUP_ID = 'zenbpm-executionListener';
// A list item keeps what the user did to it, such as having opened it, by its
// id. The id therefore follows the listener and not its position, or removing
// one listener would hand its state to the next. The listeners of an element
// are numbered as the panel first sees them, each element from zero, so that
// a model read anew gets the ids it had.
const itemNumbersOfOwners = new WeakMap();
function itemNumberOf(owner, listener) {
    let itemNumbers = itemNumbersOfOwners.get(owner);
    if (!itemNumbers) {
        itemNumbers = { ofListeners: new WeakMap(), next: 0 };
        itemNumbersOfOwners.set(owner, itemNumbers);
    }
    let itemNumber = itemNumbers.ofListeners.get(listener);
    if (itemNumber === undefined) {
        itemNumber = itemNumbers.next++;
        itemNumbers.ofListeners.set(listener, itemNumber);
    }
    return itemNumber;
}
/**
 * The list group with the reasons the engine does not run its listeners made
 * known to the panel. An entry shows the reason of its own validation only
 * while its list item is open; known to the panel, the reasons also mark the
 * group, so that a collapsed one does not hide that a deployment will fail.
 *
 * A group with such a reason opens by itself when its element is shown, and
 * is left to the user from then on. It must not follow the reasons any
 * closer: a group which closed with the last of them would take the field
 * away in which the user is correcting it.
 */
function ExecutionListenersGroup(props) {
    const { listenerErrors, ...group } = props;
    const { errors } = hooks.useContext(propertiesPanel.ErrorsContext);
    // the panel keeps whether a group is open under this path, for every element alike
    const [, setOpen] = propertiesPanel.useLayoutState(['groups', group.id, 'open'], false);
    hooks.useEffect(() => {
        if (Object.keys(listenerErrors).length > 0)
            setOpen(true);
    }, [group.element]);
    return preact.createElement(propertiesPanel.ErrorsContext.Provider, { value: { errors: { ...errors, ...listenerErrors } } }, preact.createElement(propertiesPanel.ListGroup, group));
}
/**
 * The Execution listeners group: offered where the engine runs listeners,
 * where one more listener can always be created behind the ones there, and
 * shown on any element that has listeners, those the engine reads nowhere
 * included, so that one the engine refuses or ignores there can be removed.
 * Null when neither applies.
 */
function createExecutionListenerGroup(element, injector) {
    const owner = listenerOwnerOf(element);
    const listeners = getListeners(owner);
    const listenersNotRead = listenersNotReadOf(owner);
    const eventTypes = listenerEventTypesRunOn(element);
    if (eventTypes.length === 0 && listeners.length === 0 && listenersNotRead.length === 0)
        return null;
    const commandStack = injector.get('commandStack');
    const bpmnFactory = injector.get('bpmnFactory');
    const translate = injector.get('translate');
    const eventBus = injector.get('eventBus');
    // The entries are named by the position of their listener, which is what a
    // host addresses them by.
    const entriesId = (index) => `${element.id}-zenbpm-executionListener-${index}`;
    const listenerErrors = {};
    const check = (entryId, message) => {
        if (message)
            listenerErrors[entryId] = translated(translate, message);
    };
    const isFlagged = (entries) => entries.some((entry) => entry.id in listenerErrors);
    const items = listeners.map((listener, index) => {
        const id = entriesId(index);
        const entries = [
            // extras such as `listener` are spread into the component's props by CollapsibleEntry
            { id: `${id}-eventType`, component: EventTypeEntry, isEdited: propertiesPanel.isSelectEntryEdited, listener },
            { id: `${id}-type`, component: TypeEntry, isEdited: propertiesPanel.isTextFieldEntryEdited, listener, listeners },
            { id: `${id}-retries`, component: RetriesEntry, isEdited: propertiesPanel.isTextFieldEntryEdited, listener },
        ];
        check(`${id}-eventType`, validateListenerPlacement(element, listener.eventType));
        check(`${id}-type`, validateAttribute(element, () => validateListenerType(listener.type, listener, listeners)));
        check(`${id}-retries`, validateAttribute(element, () => validateListenerRetries(listener.retries)));
        rememberARetryBackoffOf(listener);
        if (cameWithARetryBackoff(listener)) {
            entries.push({ id: `${id}-retryBackoff`, component: RetryBackoffEntry, isEdited: propertiesPanel.isTextFieldEntryEdited, listener });
            check(`${id}-retryBackoff`, validateAttribute(element, () => validateListenerRetryBackoff(retryBackoffOf(listener))));
        }
        return {
            id: `${element.id}-zenbpm-executionListener-item-${itemNumberOf(owner, listener)}`,
            label: itemLabel(translate, translate('{eventType}: {type}', {
                eventType: eventTypeLabel(translate, listener.eventType),
                type: listener.type || translate('<no type>'),
            }), isFlagged(entries)),
            entries,
            autoFocusEntry: `${id}-type`,
            remove: () => removeListener(element, listener, commandStack),
        };
    });
    // Behind them, the listeners the engine reads nowhere, each with the reason
    // or the note as its one entry.
    const itemsOfListenersNotRead = listenersNotRead.map((listenerNotRead, index) => {
        const entryId = `${element.id}-zenbpm-listenerNotRead-${index}-reason`;
        const reason = translated(translate, whyTheEngineRefuses(element, listenerNotRead));
        if (reason)
            listenerErrors[entryId] = reason;
        return {
            id: `${element.id}-zenbpm-executionListener-item-${itemNumberOf(owner, listenerNotRead.listener)}`,
            label: itemLabel(translate, labelOfAListenerNotRead(translate, listenerNotRead), reason !== null),
            entries: [{ id: entryId, component: ListenerNotReadEntry, reason, note: translate(NOTE_ON_A_LISTENER_OF_THE_PROCESS) }],
            remove: () => removeListenerNotRead(element, listenerNotRead, commandStack),
        };
    });
    // The engine runs the listeners of one event type in the order of the model,
    // so a new one goes behind the others, with the first event type the element
    // takes: `start` on a task, `end` on a start event.
    const add = eventTypes.length > 0
        ? () => {
            addListener(element, eventTypes[0], bpmnFactory, commandStack);
            setTimeout(() => eventBus.fire('propertiesPanel.showEntry', { id: `${entriesId(listeners.length)}-type` }), 0);
        }
        : undefined;
    return {
        id: EXECUTION_LISTENER_GROUP_ID,
        label: translate('Execution listeners'),
        component: ExecutionListenersGroup,
        items: [...items, ...itemsOfListenersNotRead],
        add,
        listenerErrors,
    };
}
// ─── keeping the panel in step ───────────────────────────────────────────────
const CONNECTION_COMMANDS = ['connection.create', 'connection.delete', 'connection.reconnect'];
/**
 * Whether a listener can run depends on the outgoing sequence flows of its
 * element. The modeler reports a drawn, removed or reconnected flow as a
 * change of the flow alone, also when the change is undone or redone, so the
 * panel would keep showing what held before for the element it has open. This
 * reports the elements such a flow left or leaves as changed as well. Another
 * connection, such as a message flow or an association, says nothing about a
 * listener, so its ends are left alone.
 */
function reportSourcesOfChangedSequenceFlows(injector) {
    const eventBus = injector.get('eventBus');
    const elementRegistry = injector.get('elementRegistry');
    let sources = [];
    const events = CONNECTION_COMMANDS.flatMap((command) => [
        `commandStack.${command}.executed`,
        `commandStack.${command}.reverted`,
    ]);
    eventBus.on(events, ({ context }) => {
        if (context.connection?.type !== 'bpmn:SequenceFlow')
            return;
        sources.push(context.source, context.oldSource, context.newSource, context.connection.source);
    });
    // fired once the modeler has reported the changes of the command itself
    eventBus.on('commandStack.changed', () => {
        const elements = [...new Set(sources)].filter((source) => source && elementRegistry.get(source.id) === source);
        sources = [];
        if (elements.length > 0)
            eventBus.fire('elements.changed', { elements });
    });
}

/**
 * Timer group of the ZenBPM engine.
 *
 * The stock bpmn-js-properties-panel offers the value of a timer event
 * definition (timeDate / timeDuration / timeCycle) as a plain text field. The
 * engine also takes a FEEL expression there: a value starting with `=` is
 * evaluated against the variables of the process instance when the timer is
 * created, any other value is a literal. These entries keep the ids and the
 * model of the stock ones (a `bpmn:FormalExpression` whose body is the value,
 * the `=` included) and only turn the value into a field which is either
 * static or a FEEL expression.
 */
// in the order the stock provider reads them
const TIMER_DEFINITION_TYPES = ['timeDate', 'timeCycle', 'timeDuration'];
const TIMER_ELEMENT_TYPES = ['bpmn:StartEvent', 'bpmn:IntermediateCatchEvent', 'bpmn:BoundaryEvent'];
// in the order the type select lists them
const TIMER_TYPE_OPTIONS = [
    { value: 'timeDate', label: 'Date' },
    { value: 'timeDuration', label: 'Duration' },
    { value: 'timeCycle', label: 'Cycle' },
];
/**
 * The `bpmn:TimerEventDefinition` of the element, or `undefined` if it has
 * none.
 */
function getTimerEventDefinition(element) {
    const eventDefinitions = element?.businessObject?.eventDefinitions || [];
    return eventDefinitions.find((definition) => definition.$instanceOf('bpmn:TimerEventDefinition'));
}
/**
 * Which of timeDate / timeCycle / timeDuration the timer event definition
 * carries, or `undefined` if none is set yet.
 */
function getTimerDefinitionType(timerEventDefinition) {
    if (!timerEventDefinition)
        return undefined;
    return TIMER_DEFINITION_TYPES.find((type) => timerEventDefinition.get(type) !== undefined);
}
/**
 * Whether the element is the start event of a process itself, as opposed to
 * that of an event sub-process. The engine creates its timer when the process
 * is deployed, where no process instance and so no variables exist.
 */
function isProcessStartEvent(element) {
    const bo = element?.businessObject;
    if (!bo || !bo.$instanceOf('bpmn:StartEvent'))
        return false;
    return !bo.$parent?.$instanceOf('bpmn:SubProcess');
}
function isEventSubProcessStartEvent(bo) {
    const parent = bo.$parent;
    return bo.$instanceOf('bpmn:StartEvent') && !!parent?.$instanceOf('bpmn:SubProcess') && parent.get('triggeredByEvent') === true;
}
/**
 * Whether the element is the start event of a sub-process which is no event
 * sub-process: an embedded sub-process, a transaction or an ad-hoc
 * sub-process. A timer there is no valid BPMN, and bpmn-js offers none, but a
 * model drawn elsewhere may carry one. The engine creates no timer for it:
 * the sub-process starts at once.
 */
function isPlainSubProcessStartEvent(element) {
    const bo = element?.businessObject;
    if (!bo || !bo.$instanceOf('bpmn:StartEvent'))
        return false;
    return !!bo.$parent?.$instanceOf('bpmn:SubProcess') && !isEventSubProcessStartEvent(bo);
}
// a boundary event says it with cancelActivity, a start event with isInterrupting
function isInterrupting(bo) {
    if (bo.$instanceOf('bpmn:BoundaryEvent'))
        return bo.get('cancelActivity') !== false;
    return bo.get('isInterrupting') !== false;
}
/**
 * Whether a timer of the given type (timeDate / timeDuration / timeCycle)
 * makes sense on the element. On the timer events BPMN knows, the rules are
 * those of the Zeebe provider of the stock panel, which offers a type where
 * the engine acts on it in full:
 *
 * - a date fits every timer event;
 * - a duration is measured from the moment the token arrives, the activity
 *   starts or the scope of an event sub-process becomes active. The start
 *   event of a process has no such moment, and the engine refuses one there;
 * - a cycle fits where the event can fire more than once: the start event of
 *   a process, and a non-interrupting boundary event or event sub-process
 *   start. An intermediate catch event lets its token go on with the first
 *   occurrence, an interrupting boundary event ends its activity with it and
 *   an interrupting start event of an event sub-process the enclosing scope.
 *   The engine takes a cycle there all the same, but creates one timer, for
 *   the next occurrence, and does not repeat it.
 *
 * No type fits the start event of a sub-process which is no event sub-process
 * (see isPlainSubProcessStartEvent): the engine creates no timer for it. The
 * Zeebe provider offers a date and a cycle there, as on the start event of a
 * process.
 */
function isTimerDefinitionTypeSupported(type, element) {
    const bo = element?.businessObject;
    if (!bo || isPlainSubProcessStartEvent(element))
        return false;
    const startEvent = bo.$instanceOf('bpmn:StartEvent');
    switch (type) {
        case 'timeDate':
            return true;
        case 'timeDuration':
            return !startEvent || isEventSubProcessStartEvent(bo);
        case 'timeCycle':
            if (startEvent)
                return !isEventSubProcessStartEvent(bo) || !isInterrupting(bo);
            return bo.$instanceOf('bpmn:BoundaryEvent') && !isInterrupting(bo);
    }
    return false;
}
function isTimerSupported(element) {
    const bo = element?.businessObject;
    if (!bo)
        return false;
    return TIMER_ELEMENT_TYPES.some((type) => bo.$instanceOf(type)) && !!getTimerEventDefinition(element);
}
function createTimerFormalExpression(bpmnFactory, timerEventDefinition, body) {
    const formalExpression = bpmnFactory.create('bpmn:FormalExpression', { body });
    formalExpression.$parent = timerEventDefinition;
    return formalExpression;
}
function TimerTypeEntry(props) {
    const { element } = props;
    const commandStack = bpmnJsPropertiesPanel.useService('commandStack');
    const bpmnFactory = bpmnJsPropertiesPanel.useService('bpmnFactory');
    const translate = bpmnJsPropertiesPanel.useService('translate');
    const timerEventDefinition = getTimerEventDefinition(element);
    const timerDefinitionType = getTimerDefinitionType(timerEventDefinition);
    const getValue = () => timerDefinitionType || '';
    const setValue = (value) => {
        if (value === (timerDefinitionType || ''))
            return;
        // one type at a time: the chosen one starts empty, the others are removed
        const properties = {
            timeDuration: undefined,
            timeDate: undefined,
            timeCycle: undefined,
        };
        if (value !== '') {
            properties[value] = createTimerFormalExpression(bpmnFactory, timerEventDefinition);
        }
        commandStack.execute('element.updateModdleProperties', {
            element,
            moddleElement: timerEventDefinition,
            properties,
        });
    };
    // A type is offered where it makes sense on the element (see
    // isTimerDefinitionTypeSupported). A model which carries another one all the
    // same keeps the option, for the select to show what the model holds until
    // another type is chosen.
    const getOptions = () => [
        { value: '', label: translate('<none>') },
        ...TIMER_TYPE_OPTIONS
            .filter(({ value }) => value === timerDefinitionType || isTimerDefinitionTypeSupported(value, element))
            .map(({ value, label }) => ({ value, label: translate(label) })),
    ];
    return propertiesPanel.SelectEntry({
        element,
        id: 'timerEventDefinitionType',
        label: translate('Type'),
        getValue,
        setValue,
        getOptions,
    });
}
function TimerValueEntry(props) {
    const { element } = props;
    const commandStack = bpmnJsPropertiesPanel.useService('commandStack');
    const bpmnFactory = bpmnJsPropertiesPanel.useService('bpmnFactory');
    const translate = bpmnJsPropertiesPanel.useService('translate');
    const debounce = bpmnJsPropertiesPanel.useService('debounceInput');
    const timerEventDefinition = getTimerEventDefinition(element);
    const timerDefinitionType = getTimerDefinitionType(timerEventDefinition);
    const formalExpression = timerEventDefinition.get(timerDefinitionType);
    const getValue = () => formalExpression && formalExpression.get('body');
    // The body is updated in place and kept when it is emptied: removing the
    // expression would unset the type chosen above.
    const setValue = (value) => {
        if (!formalExpression) {
            commandStack.execute('element.updateModdleProperties', {
                element,
                moddleElement: timerEventDefinition,
                properties: { [timerDefinitionType]: createTimerFormalExpression(bpmnFactory, timerEventDefinition, value) },
            });
            return;
        }
        commandStack.execute('element.updateModdleProperties', {
            element,
            moddleElement: formalExpression,
            properties: { body: value },
        });
    };
    return propertiesPanel.FeelEntry({
        element,
        id: 'timerEventDefinitionValue',
        label: translate('Value'),
        feel: 'optional',
        getValue,
        setValue,
        debounce,
        tooltip: getTimerValueTooltip(timerDefinitionType, translate, {
            processStart: isProcessStartEvent(element),
            supported: isTimerDefinitionTypeSupported(timerDefinitionType, element),
            timerCreated: !isPlainSubProcessStartEvent(element),
        }),
    });
}
function example(code, description) {
    return preact.createElement('li', null, preact.createElement('code', null, code), ' - ', description);
}
/**
 * What the value of a timer may be, with examples. The start event of a
 * process is told apart: its expression has no variables to read, and the
 * engine takes no duration there. So is a type the model carries on an
 * element where it is not offered: the tooltip says what the engine makes of
 * it.
 */
function getTimerValueTooltip(timerDefinitionType, translate, { processStart = false, supported = true, timerCreated = true } = {}) {
    if (!timerCreated) {
        return preact.createElement('div', null, preact.createElement('p', null, translate('The engine creates no timer for the start event of a sub-process which is not an event sub-process: the sub-process starts at once. Use a start event without a timer, or an event sub-process.')));
    }
    const evaluated = processStart
        ? translate('The start event of a process has no variables: an expression is evaluated when the process is deployed and can only use functions such as now().')
        : translate('The value is evaluated when the timer is created.');
    switch (timerDefinitionType) {
        case 'timeDate':
            return preact.createElement('div', null, preact.createElement('p', null, translate('A specific point in time: an ISO 8601 date and time, or a FEEL expression.')), preact.createElement('ul', null, example('2026-10-01T12:00:00Z', translate('UTC time')), example('2026-10-02T08:09:40+02:00', translate('UTC plus 2 hours zone offset')), ...(processStart
                ? [example('=now() + duration("PT1H")', translate('an hour after the process is deployed'))]
                : [
                    example('=dueAt', translate('the date and time a process variable holds')),
                    example('=date and time(sentAt) + duration("P3D")', translate('three days after a process variable')),
                ])), preact.createElement('p', null, evaluated));
        case 'timeDuration':
            if (processStart) {
                return preact.createElement('div', null, preact.createElement('p', null, translate('The engine takes no duration on the start event of a process: there is nothing to measure it from. Use a date or a cycle.')));
            }
            return preact.createElement('div', null, preact.createElement('p', null, translate('A time period: an ISO 8601 duration, or a FEEL expression.')), preact.createElement('ul', null, example('PT15S', translate('15 seconds')), example('PT1H30M', translate('1 hour and 30 minutes')), example('P14D', translate('14 days')), example('=reminderAfter', translate('the duration a process variable holds')), example('=date and time(deadline) - now()', translate('the time left until a process variable; at once if it has passed'))), preact.createElement('p', null, evaluated));
        case 'timeCycle':
            return preact.createElement('div', null, ...(supported ? [] : [
                preact.createElement('p', null, translate('A cycle is not repeated on this event: the engine fires the timer once at most, at the next occurrence of the cycle. A date or a duration fits such an event better.')),
            ]), preact.createElement('p', null, translate('A cycle: an ISO 8601 repeating interval, a cron expression, or a FEEL expression.')), preact.createElement('ul', null, example('R5/PT10S', translate('every 10 seconds, up to 5 times')), example('R/P1D', translate('every day, infinitely')), example('0 0 9-17 * * MON-FRI', translate('every hour on the hour from 9 a.m. to 5 p.m., Monday to Friday, in the time zone of the engine')), ...(processStart ? [] : [example('=reminderCycle', translate('the cycle a process variable holds'))])), preact.createElement('p', null, processStart
                ? evaluated
                : translate('The value is evaluated once, when the first timer of the cycle is created.')));
    }
    return undefined;
}
// ─── exported entry list ─────────────────────────────────────────────────────
/**
 * Entries of the timer group: the type of the timer, and its value once a type
 * is chosen. Empty for an element without a timer event definition.
 */
function TimerProps(element) {
    if (!isTimerSupported(element))
        return [];
    const entries = [
        { id: 'timerEventDefinitionType', component: TimerTypeEntry, isEdited: propertiesPanel.isSelectEntryEdited },
    ];
    if (getTimerDefinitionType(getTimerEventDefinition(element))) {
        entries.push({ id: 'timerEventDefinitionValue', component: TimerValueEntry, isEdited: propertiesPanel.isFeelEntryEdited });
    }
    return entries;
}

const PROVIDER_PRIORITY = 500;
/**
 * Drop extension attributes which are no longer supported by ZenBPM when a
 * legacy diagram is imported. The current moddle descriptor retains unknown
 * attributes in `$attrs`, so they would otherwise survive a save unchanged.
 * Use the command stack so hosts are notified that the imported diagram needs
 * to be saved and the cleanup remains undoable.
 */
function removeUnsupportedPropertiesOnImport(injector) {
    const eventBus = injector.get('eventBus');
    eventBus.on('import.done', ({ error }) => {
        if (error)
            return;
        const commandStack = injector.get('commandStack');
        const elementRegistry = injector.get('elementRegistry');
        const commands = [];
        for (const element of elementRegistry.getAll()) {
            const extensions = element.businessObject?.extensionElements?.values || [];
            for (const extension of extensions) {
                const properties = {};
                if (extension.$type === 'zenbpm:CalledElement') {
                    if (extension.bindingType === 'deployment') {
                        properties.bindingType = undefined;
                    }
                    for (const property of [
                        'propagateAllChildVariables',
                        'propagateAllParentVariables',
                    ]) {
                        if (Object.prototype.hasOwnProperty.call(extension.$attrs || {}, property)) {
                            properties[property] = undefined;
                        }
                    }
                }
                else if (extension.$type === 'zenbpm:CalledDecision' && extension.bindingType === 'deployment') {
                    properties.bindingType = undefined;
                }
                if (Object.keys(properties).length) {
                    commands.push({
                        cmd: 'element.updateModdleProperties',
                        context: { element, moddleElement: extension, properties },
                    });
                }
            }
        }
        if (commands.length) {
            commandStack.execute('properties-panel.multi-command-executor', commands);
        }
    });
}
class ZenBpmPropertiesProvider {
    static $inject = ['propertiesPanel', 'injector'];
    _injector;
    constructor(propertiesPanel, injector) {
        this._injector = injector;
        propertiesPanel.registerProvider(PROVIDER_PRIORITY, this);
        // When the Zen Form editor is submitted, scan form field variables
        // and automatically add them to the output mapping.
        setupFormSaveHandler(injector);
        removeUnsupportedPropertiesOnImport(injector);
        // Whether a listener can run depends on the outgoing sequence flows of its element.
        reportSourcesOfChangedSequenceFlows(injector);
    }
    getGroups(element) {
        return (groups) => {
            const translate = this._injector.get('translate');
            // ── Implementation (Business Rule Task only) ─────────────────────────
            if (element.type === 'bpmn:BusinessRuleTask') {
                groups.push({
                    id: 'zenbpm-implementation',
                    label: translate('Implementation'),
                    entries: ImplementationProps(),
                    component: propertiesPanel.Group,
                });
            }
            // ── Task Definition ──────────────────────────────────────────────────
            // Shown for User Tasks and all service-task-like types (including the
            // Message Intermediate Throw Event) except BusinessRuleTask, where it is
            // only shown for Job worker implementation.
            const showTaskDefinition = element.type === 'bpmn:UserTask' ||
                (isServiceTaskLike(element) && element.type !== 'bpmn:BusinessRuleTask') ||
                (element.type === 'bpmn:BusinessRuleTask' && getImplementationType(element) === 'jobWorker');
            if (showTaskDefinition) {
                groups.push({
                    id: 'zenbpm-taskDefinition',
                    label: translate('Task definition'),
                    entries: TaskDefinitionProps(element),
                    component: propertiesPanel.Group,
                });
            }
            // ── Called Decision ──────────────────────────────────────────────────
            if (element.type === 'bpmn:BusinessRuleTask' && getImplementationType(element) === 'dmnDecision') {
                groups.push({
                    id: 'zenbpm-calledDecision',
                    label: translate('Called decision'),
                    entries: CalledDecisionProps(element),
                    component: propertiesPanel.Group,
                });
            }
            // ── Called Element ───────────────────────────────────────────────────
            if (element.type === 'bpmn:CallActivity') {
                groups.push({
                    id: 'zenbpm-calledElement',
                    label: translate('Called element'),
                    entries: CalledElementProps(element),
                    component: propertiesPanel.Group,
                });
            }
            // ── Business key ─────────────────────────────────────────────────────
            const isChildProcessActivity = element.type === 'bpmn:CallActivity' ||
                (element.type === 'bpmn:SubProcess' && !element.businessObject.triggeredByEvent);
            if (isChildProcessActivity) {
                groups.push({
                    id: 'zenbpm-businessKey',
                    label: translate('Business key'),
                    entries: BusinessKeyProps(),
                    component: propertiesPanel.Group,
                });
            }
            // ── Assignment Definition ────────────────────────────────────────────
            if (element.type === 'bpmn:UserTask') {
                groups.push({
                    id: 'zenbpm-assignmentDefinition',
                    label: translate('Assignment'),
                    entries: AssignmentDefinitionProps(element),
                    component: propertiesPanel.Group,
                });
            }
            // ── Execution listeners ──────────────────────────────────────────────
            // Offered where the engine runs listeners, and shown on any element that
            // has listeners, so that one the engine does not run there is removable.
            const executionListenerGroup = createExecutionListenerGroup(element, this._injector);
            if (executionListenerGroup)
                groups.push(executionListenerGroup);
            // ── Input mapping ────────────────────────────────────────────────────
            const inputGroup = createInputMappingGroup(element, this._injector);
            if (inputGroup)
                groups.push(inputGroup);
            // ── Output mapping ───────────────────────────────────────────────────
            const outputGroup = createOutputMappingGroup(element, this._injector);
            if (outputGroup)
                groups.push(outputGroup);
            // ── Multi-Instance ───────────────────────────────────────────────────
            // The standard bpmn-js-properties-panel adds zeebe:LoopCharacteristics
            // entries to the 'multiInstance' group. We replace the entire group with
            // our zenbpm:LoopCharacteristics entries to avoid duplicate fields.
            const multiInstanceEntries = MultiInstanceProps(element);
            if (multiInstanceEntries.length) {
                const existingGroupIdx = groups.findIndex((g) => g.id === 'multiInstance');
                if (existingGroupIdx !== -1) {
                    groups[existingGroupIdx].entries = multiInstanceEntries;
                }
                else {
                    groups.push({
                        id: 'multiInstance',
                        label: translate('Multi-instance'),
                        entries: multiInstanceEntries,
                        component: propertiesPanel.Group,
                    });
                }
            }
            // ── Message (Message Intermediate Throw Event) ──────────────────────
            // The engine executes a message throw event as a job configured by the
            // Task definition group above, so the stock 'message' group (global
            // message reference + name) does not apply and is removed.
            if (isMessageThrowEvent(element)) {
                const messageGroupIdx = groups.findIndex((g) => g.id === 'message');
                if (messageGroupIdx !== -1) {
                    groups.splice(messageGroupIdx, 1);
                }
            }
            // ── Message subscription correlation key ────────────────────────────
            // Appended to the standard 'message' group (created by bpmn-js-properties-panel)
            // so it sits right under the message name, mirroring the zeebe:Subscription UX.
            const correlationKeyEntries = CorrelationKeyProps(element);
            if (correlationKeyEntries.length) {
                const messageGroup = groups.find((g) => g.id === 'message');
                if (messageGroup) {
                    messageGroup.entries = [...messageGroup.entries, ...correlationKeyEntries];
                }
                else {
                    groups.push({
                        id: 'message',
                        label: translate('Message'),
                        entries: correlationKeyEntries,
                        component: propertiesPanel.Group,
                    });
                }
            }
            // ── Condition expression ─────────────────────────────────────────────
            // The standard bpmn-js-properties-panel already adds a 'conditionExpression'
            // entry to the 'condition' group. We replace the entire group so that only
            // the FEEL-based ZenBPM entry is shown (avoids a duplicate field).
            const conditionEntries = ConditionExpressionProps(element);
            if (conditionEntries.length) {
                const conditionGroupIdx = groups.findIndex((g) => g.id === 'condition');
                if (conditionGroupIdx !== -1) {
                    // Replace the standard entries with our FEEL entry
                    groups[conditionGroupIdx].entries = conditionEntries;
                }
                else {
                    groups.push({
                        id: 'zenbpm-condition',
                        label: translate('Condition'),
                        entries: conditionEntries,
                        component: propertiesPanel.Group,
                    });
                }
            }
            // ── Timer ────────────────────────────────────────────────────────────
            // The stock 'timer' group offers the timer value as a plain text field.
            // The engine also takes a FEEL expression there, so the entries are
            // replaced by ones whose value is either static or a FEEL expression.
            const timerEntries = TimerProps(element);
            if (timerEntries.length) {
                const timerGroup = groups.find((g) => g.id === 'timer');
                if (timerGroup) {
                    timerGroup.entries = timerEntries;
                }
                else {
                    groups.push({
                        id: 'timer',
                        label: translate('Timer'),
                        entries: timerEntries,
                        component: propertiesPanel.Group,
                    });
                }
            }
            // ── Version Tag (appended to General) ───────────────────────────────
            const versionTagEntries = VersionTagProps(element);
            if (versionTagEntries.length) {
                const generalGroup = groups.find((g) => g.id === 'general');
                if (generalGroup) {
                    generalGroup.entries = [...generalGroup.entries, ...versionTagEntries];
                }
                else {
                    groups.push({
                        id: 'general',
                        label: translate('General'),
                        entries: versionTagEntries,
                        component: propertiesPanel.Group,
                    });
                }
            }
            // ── Extension properties (zenbpm:Properties / zenbpm:Property) ──────
            // Generic key/value list available on any element. Mirrors Zeebe's
            // zeebe:Properties/zeebe:Property; in ZenBPM it is used to attach
            // arbitrary metadata (e.g. the ZEN_FORM JSON for a UserTask) and is
            // preserved on round-trip even though the engine does not read the
            // values at runtime.
            groups.push(ExtensionPropertiesGroup(element, this._injector));
            // ── Example data (dedicated UI for known *Modeler:* properties) ────
            // The Camunda/ZenBPM Modeler stores example input/output data on
            // tasks as `camundaModeler:exampleOutputJson` etc. (renamed to
            // `zenbpmModeler:*` on import). These are surfaced here as typed
            // JSON-validated fields instead of the generic key/value list.
            const exampleDataEntries = ExampleDataProps(element);
            if (exampleDataEntries.length) {
                groups.push({
                    id: 'zenbpm-exampleData',
                    label: translate('Example data'),
                    entries: exampleDataEntries,
                    component: propertiesPanel.Group,
                });
            }
            // ── Zen Form ─────────────────────────────────────────────────────────
            if (element.type === 'bpmn:UserTask') {
                groups.push({
                    id: 'zenbpm-form',
                    label: translate('Zen Form'),
                    entries: ZenFormProps(element),
                    component: propertiesPanel.Group,
                });
            }
            return groups;
        };
    }
}

var index = {
    __init__: ['zenbpmPropertiesProvider'],
    zenbpmPropertiesProvider: ['type', ZenBpmPropertiesProvider]
};

const ZEEBE_NAMESPACE_URI = 'xmlns:zeebe="http://camunda.org/schema/zeebe/1.0"';
const ZENBPM_NAMESPACE_URI = 'xmlns:zenbpm="http://zenbpm.pbinitiative.org/1.0"';
/**
 * Camunda Modeler stores UI-only metadata on BPMN elements via `zeebe:Property`
 * extension elements whose `name` carries a `camundaModeler:` prefix (e.g.
 * `name="camundaModeler:exampleOutputJson"`). On import we rename that prefix
 * to our own `zenbpmModeler:` so the moddle model is self-consistent; on
 * export back to Camunda we reverse the rename.
 */
const CAMUNDA_MODELER_PREFIX = 'name="camundaModeler:';
const ZENBPM_MODELER_PREFIX = 'name="zenbpmModeler:';
/**
 * Rewrite Camunda/Zeebe-flavoured XML into the ZenBPM flavour.
 *
 *   <zeebe:property name="camundaModeler:foo" value="{}"/>
 *     →  <zenbpm:property name="zenbpmModeler:foo" value="{}"/>
 *
 * Intended to be called by the host application **before** `modeler.importXML()`.
 * It is a text-level transform, so it is best-effort: the `name` rewrite
 * matches anywhere a literal `name="camundaModeler:` appears. That prefix is
 * specific enough not to collide with any other attribute in valid BPMN/ZenBPM
 * XML.
 */
function normalizeZeebeXml(xml) {
    return xml
        .replace(new RegExp(ZEEBE_NAMESPACE_URI, 'g'), ZENBPM_NAMESPACE_URI)
        .replace(new RegExp("<zeebe:", 'g'), "<zenbpm:")
        .replace(new RegExp("</zeebe:", 'g'), "</zenbpm:")
        .replace(new RegExp(CAMUNDA_MODELER_PREFIX, 'g'), ZENBPM_MODELER_PREFIX);
}
/**
 * Inverse of {@link normalizeZeebeXml}. Rewrites ZenBPM-flavoured XML into a
 * Camunda/Zeebe-flavoured XML that Camunda Modeler / Zeebe tooling can read.
 *
 *   <zenbpm:property name="zenbpmModeler:foo" value="{}"/>
 *     →  <zeebe:property name="camundaModeler:foo" value="{}"/>
 *
 * Intended to be called by the host application **after** `modeler.saveXML()`
 * to produce a Camunda-compatible export.
 */
function denormalizeToZeebeXml(xml) {
    return xml
        .replace(new RegExp(ZENBPM_NAMESPACE_URI, 'g'), ZEEBE_NAMESPACE_URI)
        .replace(new RegExp("<zenbpm:", 'g'), "<zeebe:")
        .replace(new RegExp("</zenbpm:", 'g'), "</zeebe:")
        .replace(new RegExp(ZENBPM_MODELER_PREFIX, 'g'), CAMUNDA_MODELER_PREFIX);
}

exports.ZenBpmPropertiesProviderModule = index;
exports.denormalizeToZeebeXml = denormalizeToZeebeXml;
exports.normalizeZeebeXml = normalizeZeebeXml;
//# sourceMappingURL=index.cjs.map
