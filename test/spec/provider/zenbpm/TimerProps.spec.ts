import { expect } from 'chai';
import TestContainer from 'mocha-test-container-support';

import { act, fireEvent, render } from '@testing-library/preact';
import { query as domQuery, queryAll as domQueryAll } from 'min-dom';

import {
  TOOLTIP_OPEN_DELAY,
  bootstrapZenBpmPropertiesPanel,
  changeInput,
  clickInput,
  findGroup,
  getBpmnJS,
  inject,
  setEditorValue,
} from 'test/TestHelper';

import {
  getTimerDefinitionType,
  getTimerEventDefinition,
  getTimerValueTooltip,
  isPlainSubProcessStartEvent,
  isProcessStartEvent,
  isTimerDefinitionTypeSupported,
} from 'lib/provider/zenbpm/parts/TimerProps';

import diagramXML from './fixtures/Timer.bpmn';

const TIMER_GROUP = 'timer';
const TYPE_ENTRY = 'timerEventDefinitionType';
const VALUE_ENTRY = 'timerEventDefinitionValue';


describe('provider/zenbpm - timer event definition', function() {
  let container: HTMLElement;

  beforeEach(function() {
    container = TestContainer.get(this);
  });

  beforeEach(bootstrapZenBpmPropertiesPanel(diagramXML));

  async function select(elementRegistry: any, selection: any, id: string) {
    const element = elementRegistry.get(id);
    await act(() => {
      selection.select(element);
    });
    return element;
  }

  function typeSelect() {
    return domQuery(`[data-entry-id="${TYPE_ENTRY}"] select`, container) as HTMLSelectElement;
  }

  // the types the select offers, as value:label
  function typeOptions() {
    return Array.from(typeSelect().options).map((option) => `${option.value}:${option.label}`);
  }

  function valueEntry() {
    return domQuery(`[data-entry-id="${VALUE_ENTRY}"]`, container) as HTMLElement;
  }

  function staticInput() {
    return domQuery(`input[name="${VALUE_ENTRY}"]`, container) as HTMLInputElement;
  }

  function feelEditor() {
    return domQuery(`[data-entry-id="${VALUE_ENTRY}"] [role="textbox"]`, container) as HTMLElement;
  }

  function feelToggle() {
    return domQuery(`[data-entry-id="${VALUE_ENTRY}"] .bio-properties-panel-feel-icon`, container) as HTMLButtonElement;
  }

  // the body of the timer value, the `=` of an expression included
  function timerValue(element: any, type: string) {
    return getTimerEventDefinition(element).get(type)?.get('body');
  }

  async function saveXML() {
    const { xml } = await getBpmnJS().saveXML({ format: true });
    return xml as string;
  }


  describe('group', function() {

    const NONE = ':<none>';
    const DATE = 'timeDate:Date';
    const DURATION = 'timeDuration:Duration';
    const CYCLE = 'timeCycle:Cycle';

    // a cycle is offered only where the event can fire more than once
    for (const [ id, options ] of [
      [ 'TimerCatch_Literal', [ NONE, DATE, DURATION ] ],
      [ 'TimerCatch_Expression', [ NONE, DATE, DURATION ] ],
      [ 'TimerCatch_Empty', [ NONE, DATE, DURATION ] ],
      [ 'TimerCatch_Gateway', [ NONE, DATE, DURATION ] ],
      [ 'TimerBoundary_Interrupting', [ NONE, DATE, DURATION ] ],
      [ 'TimerBoundary_NonInterrupting', [ NONE, DATE, DURATION, CYCLE ] ],
      [ 'TimerStart_EventSubProcessInterrupting', [ NONE, DATE, DURATION ] ],
      [ 'TimerStart_EventSubProcess', [ NONE, DATE, DURATION, CYCLE ] ],
      [ 'TimerStart_Process', [ NONE, DATE, CYCLE ] ],
    ] as [ string, string[] ][]) {
      it(`should offer the timer types which fit ${id}`, inject(async function(elementRegistry, selection) {
        await select(elementRegistry, selection, id);

        expect(findGroup(container, TIMER_GROUP), 'timer group').to.exist;
        expect(domQueryAll(`[data-entry-id="${TYPE_ENTRY}"]`, container), 'type entries').to.have.length(1);
        expect(typeOptions()).to.eql(options);
      }));
    }


    for (const id of [
      'TimerCatch_Literal',
      'TimerCatch_Expression',
      'TimerBoundary_Interrupting',
      'TimerBoundary_NonInterrupting',
      'TimerStart_EventSubProcess',
      'TimerStart_EventSubProcessInterrupting',
    ]) {
      it(`should offer a static or FEEL value on ${id}`, inject(async function(elementRegistry, selection) {
        await select(elementRegistry, selection, id);

        expect(domQueryAll(`[data-entry-id="${VALUE_ENTRY}"]`, container), 'value entries').to.have.length(1);

        const toggle = feelToggle();
        expect(toggle, 'FEEL toggle').to.exist;
        expect(toggle.disabled, 'FEEL is optional').to.be.false;
      }));
    }


    it('should tell where a timer type fits', inject(function(elementRegistry) {
      const supported = (id: string) => [ 'timeDate', 'timeDuration', 'timeCycle' ]
        .filter((type) => isTimerDefinitionTypeSupported(type, elementRegistry.get(id)));

      expect(supported('TimerStart_Process')).to.eql([ 'timeDate', 'timeCycle' ]);
      expect(supported('TimerStart_ProcessWithDuration')).to.eql([ 'timeDate', 'timeCycle' ]);
      expect(supported('TimerCatch_Cycle')).to.eql([ 'timeDate', 'timeDuration' ]);
      expect(supported('TimerBoundary_Interrupting')).to.eql([ 'timeDate', 'timeDuration' ]);
      expect(supported('TimerBoundary_NonInterrupting')).to.eql([ 'timeDate', 'timeDuration', 'timeCycle' ]);
      expect(supported('TimerStart_EventSubProcessInterrupting')).to.eql([ 'timeDate', 'timeDuration' ]);
      expect(supported('TimerStart_EventSubProcess')).to.eql([ 'timeDate', 'timeDuration', 'timeCycle' ]);
      expect(supported('TimerCatch_Gateway')).to.eql([ 'timeDate', 'timeDuration' ]);
      expect(supported('TimerStart_SubProcess')).to.eql([]);

      expect(isTimerDefinitionTypeSupported('timeSomething', elementRegistry.get('TimerCatch_Literal'))).to.be.false;
      expect(isTimerDefinitionTypeSupported('timeDate', undefined)).to.be.false;
    }));


    it('should offer no cycle on an intermediate catch event whatever type is chosen', inject(async function(elementRegistry, selection) {
      await select(elementRegistry, selection, 'TimerCatch_Literal');

      for (const type of [ 'timeDate', '', 'timeDuration' ]) {
        await act(() => fireEvent.change(typeSelect(), { target: { value: type } }));

        expect(typeSelect().value, `chosen ${type}`).to.equal(type);
        expect(typeOptions(), `chosen ${type}`).to.eql([ NONE, DATE, DURATION ]);
      }
    }));


    it('should show the cycle an intermediate catch event carries, until another type is chosen', inject(async function(elementRegistry, selection) {
      const event = await select(elementRegistry, selection, 'TimerCatch_Cycle');

      expect(typeSelect().value).to.equal('timeCycle');
      expect(typeOptions()).to.eql([ NONE, DATE, DURATION, CYCLE ]);
      expect(staticInput().value).to.equal('R4/PT20S');

      await act(() => fireEvent.change(typeSelect(), { target: { value: 'timeDuration' } }));

      expect(getTimerDefinitionType(getTimerEventDefinition(event))).to.equal('timeDuration');
      expect(typeOptions()).to.eql([ NONE, DATE, DURATION ]);
      expect(await saveXML()).not.to.contain('R4/PT20S');
    }));


    it('should follow a boundary event which becomes interrupting', inject(async function(elementRegistry, selection, modeling) {
      const event = await select(elementRegistry, selection, 'TimerBoundary_NonInterrupting');

      // the cycle it carries stays on show
      await act(() => modeling.updateProperties(event, { cancelActivity: true }));
      expect(typeSelect().value).to.equal('timeCycle');
      expect(typeOptions()).to.eql([ NONE, DATE, DURATION, CYCLE ]);

      await act(() => fireEvent.change(typeSelect(), { target: { value: 'timeDate' } }));
      expect(typeOptions()).to.eql([ NONE, DATE, DURATION ]);

      await act(() => modeling.updateProperties(event, { cancelActivity: false }));
      expect(typeOptions()).to.eql([ NONE, DATE, DURATION, CYCLE ]);
    }));


    it('should follow the start event of an event sub-process which becomes non-interrupting', inject(async function(elementRegistry, selection, modeling) {
      const event = await select(elementRegistry, selection, 'TimerStart_EventSubProcessInterrupting');
      expect(typeOptions()).to.eql([ NONE, DATE, DURATION ]);

      await act(() => modeling.updateProperties(event, { isInterrupting: false }));
      expect(typeOptions()).to.eql([ NONE, DATE, DURATION, CYCLE ]);
    }));


    it('should follow the start event of an event sub-process which becomes interrupting', inject(async function(elementRegistry, selection, modeling) {
      const event = await select(elementRegistry, selection, 'TimerStart_EventSubProcess');

      // the cycle it carries stays on show
      await act(() => modeling.updateProperties(event, { isInterrupting: true }));
      expect(typeSelect().value).to.equal('timeCycle');
      expect(typeOptions()).to.eql([ NONE, DATE, DURATION, CYCLE ]);
      expect(staticInput().value).to.equal('R3/PT10S');

      await act(() => fireEvent.change(typeSelect(), { target: { value: 'timeDuration' } }));
      expect(typeOptions()).to.eql([ NONE, DATE, DURATION ]);
    }));


    // no valid BPMN, and the engine creates no timer for it
    it('should offer no timer type on the start event of a sub-process which is no event sub-process', inject(async function(elementRegistry, selection) {
      const event = await select(elementRegistry, selection, 'TimerStart_SubProcess');

      // the date it carries stays on show
      expect(typeSelect().value).to.equal('timeDate');
      expect(typeOptions()).to.eql([ NONE, DATE ]);
      expect(staticInput().value).to.equal('2026-10-01T12:00:00Z');

      await act(() => fireEvent.change(typeSelect(), { target: { value: '' } }));

      expect(getTimerDefinitionType(getTimerEventDefinition(event))).not.to.exist;
      expect(typeOptions()).to.eql([ NONE ]);
    }));


    it('should offer no duration on the start event of a process', inject(async function(elementRegistry, selection) {
      await select(elementRegistry, selection, 'TimerStart_Process');

      expect(findGroup(container, TIMER_GROUP), 'timer group').to.exist;
      expect(typeOptions()).to.eql([ ':<none>', 'timeDate:Date', 'timeCycle:Cycle' ]);

      const toggle = feelToggle();
      expect(toggle, 'FEEL toggle').to.exist;
      expect(toggle.disabled, 'FEEL is optional').to.be.false;
    }));


    it('should offer no duration on the start event of a process whatever type is chosen', inject(async function(elementRegistry, selection) {
      await select(elementRegistry, selection, 'TimerStart_Process');

      for (const type of [ 'timeDate', '', 'timeCycle' ]) {
        await act(() => fireEvent.change(typeSelect(), { target: { value: type } }));

        expect(typeSelect().value, `chosen ${type}`).to.equal(type);
        expect(typeOptions(), `chosen ${type}`).to.eql([ ':<none>', 'timeDate:Date', 'timeCycle:Cycle' ]);
      }
    }));


    it('should show the duration a start event of a process carries, until another type is chosen', inject(async function(elementRegistry, selection) {
      const event = await select(elementRegistry, selection, 'TimerStart_ProcessWithDuration');

      expect(typeSelect().value).to.equal('timeDuration');
      expect(typeOptions()).to.eql([ ':<none>', 'timeDate:Date', 'timeDuration:Duration', 'timeCycle:Cycle' ]);
      expect(staticInput().value).to.equal('PT1H');

      await act(() => fireEvent.change(typeSelect(), { target: { value: 'timeDate' } }));

      expect(getTimerDefinitionType(getTimerEventDefinition(event))).to.equal('timeDate');
      expect(typeOptions()).to.eql([ ':<none>', 'timeDate:Date', 'timeCycle:Cycle' ]);
      expect(await saveXML()).not.to.contain('PT1H');
    }));


    it('should offer only the type while none is chosen', inject(async function(elementRegistry, selection) {
      await select(elementRegistry, selection, 'TimerCatch_Empty');

      expect(findGroup(container, TIMER_GROUP), 'timer group').to.exist;
      expect(typeSelect().value).to.equal('');
      expect(valueEntry(), 'value entry').not.to.exist;
    }));


    for (const id of [ 'MessageCatch_1', 'UserTask_1' ]) {
      it(`should not show for ${id}`, inject(async function(elementRegistry, selection) {
        await select(elementRegistry, selection, id);

        expect(findGroup(container, TIMER_GROUP), 'timer group').not.to.exist;
      }));
    }

  });


  describe('static value', function() {

    it('should display a literal in a plain input', inject(async function(elementRegistry, selection) {
      await select(elementRegistry, selection, 'TimerCatch_Literal');

      expect(typeSelect().value).to.equal('timeDuration');
      expect(staticInput(), 'plain input').to.exist;
      expect(staticInput().value).to.equal('PT15M');
      expect(feelEditor(), 'FEEL editor').not.to.exist;
    }));


    it('should keep a literal a literal on update', inject(async function(elementRegistry, selection) {
      const event = await select(elementRegistry, selection, 'TimerCatch_Literal');

      changeInput(staticInput(), 'P14D');

      expect(timerValue(event, 'timeDuration')).to.equal('P14D');
      expect(await saveXML()).to.contain('<bpmn:timeDuration xsi:type="bpmn:tFormalExpression">P14D</bpmn:timeDuration>');
    }));


    it('should keep the type when the value is cleared', inject(async function(elementRegistry, selection) {
      const event = await select(elementRegistry, selection, 'TimerCatch_Literal');

      changeInput(staticInput(), '');

      expect(timerValue(event, 'timeDuration')).not.to.exist;
      expect(getTimerDefinitionType(getTimerEventDefinition(event))).to.equal('timeDuration');
      expect(typeSelect().value).to.equal('timeDuration');
      expect(valueEntry(), 'value entry').to.exist;
    }));


    it('should display a cron cycle of a process start event', inject(async function(elementRegistry, selection) {
      await select(elementRegistry, selection, 'TimerStart_Process');

      expect(typeSelect().value).to.equal('timeCycle');
      expect(staticInput().value).to.equal('0 2 * * *');
    }));

  });


  describe('FEEL expression', function() {

    it('should display an expression in the FEEL editor', inject(async function(elementRegistry, selection) {
      await select(elementRegistry, selection, 'TimerCatch_Expression');

      expect(typeSelect().value).to.equal('timeDate');
      expect(feelEditor(), 'FEEL editor').to.exist;
      expect(feelEditor().textContent).to.equal('dueAt');
      expect(domQuery('.bio-properties-panel-feel-editor-container', valueEntry())).to.exist;
      expect(staticInput(), 'plain input').not.to.exist;
    }));


    it('should keep the = of an expression on update', inject(async function(elementRegistry, selection) {
      const event = await select(elementRegistry, selection, 'TimerCatch_Expression');

      await setEditorValue(feelEditor(), 'date and time(sentAt) + duration("P3D")');

      expect(timerValue(event, 'timeDate')).to.equal('=date and time(sentAt) + duration("P3D")');
      expect(await saveXML()).to.contain(
        '<bpmn:timeDate xsi:type="bpmn:tFormalExpression">=date and time(sentAt) + duration("P3D")</bpmn:timeDate>'
      );
    }));


    it('should escape an expression in the XML and read it back', inject(async function(elementRegistry, selection) {
      const event = await select(elementRegistry, selection, 'TimerCatch_Expression');

      await setEditorValue(feelEditor(), 'if priority < 5 then early else late');

      expect(timerValue(event, 'timeDate')).to.equal('=if priority < 5 then early else late');
      expect(await saveXML()).to.contain(
        '<bpmn:timeDate xsi:type="bpmn:tFormalExpression">=if priority &lt; 5 then early else late</bpmn:timeDate>'
      );
    }));


    for (const [ id, type, expression ] of [
      [ 'TimerBoundary_Interrupting', 'timeDuration', 'waitFor' ],
      [ 'TimerBoundary_NonInterrupting', 'timeCycle', 'reminderCycle' ],
    ]) {
      it(`should display the expression of ${id}`, inject(async function(elementRegistry, selection) {
        await select(elementRegistry, selection, id);

        expect(typeSelect().value).to.equal(type);
        expect(feelEditor().textContent).to.equal(expression);
      }));
    }


    it('should turn a static value into an expression with the FEEL toggle', inject(async function(elementRegistry, selection) {
      const event = await select(elementRegistry, selection, 'TimerCatch_Literal');

      await act(() => {
        clickInput(feelToggle());
      });

      expect(timerValue(event, 'timeDuration')).to.equal('=PT15M');
      expect(feelEditor(), 'FEEL editor').to.exist;
      expect(staticInput(), 'plain input').not.to.exist;
    }));


    it('should turn an expression into a static value with the FEEL toggle', inject(async function(elementRegistry, selection) {
      const event = await select(elementRegistry, selection, 'TimerCatch_Expression');

      await act(() => {
        clickInput(feelToggle());
      });

      expect(timerValue(event, 'timeDate')).to.equal('dueAt');
      expect(staticInput(), 'plain input').to.exist;
      expect(staticInput().value).to.equal('dueAt');
      expect(feelEditor(), 'FEEL editor').not.to.exist;
    }));


    it('should become an expression when = is typed into the static input', inject(async function(elementRegistry, selection) {
      const event = await select(elementRegistry, selection, 'TimerCatch_Literal');

      changeInput(staticInput(), '=waitFor');
      await act(() => {});

      expect(timerValue(event, 'timeDuration')).to.equal('=waitFor');
      expect(feelEditor(), 'FEEL editor').to.exist;
    }));

  });


  describe('type', function() {

    it('should start a chosen type with an empty value', inject(async function(elementRegistry, selection) {
      const event = await select(elementRegistry, selection, 'TimerCatch_Empty');

      await act(() => fireEvent.change(typeSelect(), { target: { value: 'timeDate' } }));

      const timerEventDefinition = getTimerEventDefinition(event);
      expect(getTimerDefinitionType(timerEventDefinition)).to.equal('timeDate');
      expect(timerEventDefinition.get('timeDate').$type).to.equal('bpmn:FormalExpression');
      expect(timerValue(event, 'timeDate')).not.to.exist;
      expect(valueEntry(), 'value entry').to.exist;
      expect(staticInput().value).to.equal('');

      changeInput(staticInput(), '=dueAt');
      expect(timerValue(event, 'timeDate')).to.equal('=dueAt');
      expect(await saveXML()).to.contain('<bpmn:timeDate xsi:type="bpmn:tFormalExpression">=dueAt</bpmn:timeDate>');
    }));


    it('should replace the value of the former type', inject(async function(elementRegistry, selection) {
      const event = await select(elementRegistry, selection, 'TimerCatch_Expression');

      await act(() => fireEvent.change(typeSelect(), { target: { value: 'timeDuration' } }));

      const timerEventDefinition = getTimerEventDefinition(event);
      expect(timerEventDefinition.get('timeDate')).not.to.exist;
      expect(timerEventDefinition.get('timeCycle')).not.to.exist;
      expect(getTimerDefinitionType(timerEventDefinition)).to.equal('timeDuration');
      expect(timerValue(event, 'timeDuration')).not.to.exist;

      const xml = await saveXML();
      expect(xml).not.to.contain('=dueAt');
    }));


    it('should remove the value with <none>', inject(async function(elementRegistry, selection) {
      const event = await select(elementRegistry, selection, 'TimerCatch_Literal');

      await act(() => fireEvent.change(typeSelect(), { target: { value: '' } }));

      expect(getTimerDefinitionType(getTimerEventDefinition(event))).not.to.exist;
      expect(valueEntry(), 'value entry').not.to.exist;
      expect(await saveXML()).not.to.contain('PT15M');
    }));

  });


  describe('tooltip', function() {

    function tooltipText(type: string, processStart = false, supported = true, timerCreated = true) {
      const { container: tooltip } = render(
        getTimerValueTooltip(type, (text: string) => text, { processStart, supported, timerCreated }),
      );
      return tooltip.textContent as string;
    }

    // the tooltip the panel shows for the value: its label opens it a moment
    // after the pointer enters
    async function valueTooltip() {
      const label = domQuery(`[data-entry-id="${VALUE_ENTRY}"] .bio-properties-panel-tooltip-wrapper`, container) as HTMLElement;
      await act(() => fireEvent.mouseEnter(label));
      await act(() => new Promise((resolve) => setTimeout(resolve, TOOLTIP_OPEN_DELAY + 50)));
      return (domQuery('.bio-properties-panel-tooltip', label) as HTMLElement).textContent as string;
    }

    it('should tell the start event of a process from the other timer events', inject(function(elementRegistry) {
      for (const id of [ 'TimerStart_Process', 'TimerStart_ProcessWithDuration' ]) {
        expect(isProcessStartEvent(elementRegistry.get(id)), id).to.be.true;
      }

      for (const id of [
        'TimerStart_EventSubProcess',
        'TimerCatch_Literal',
        'TimerBoundary_Interrupting',
        'UserTask_1',
      ]) {
        expect(isProcessStartEvent(elementRegistry.get(id)), id).to.be.false;
      }
    }));


    it('should offer expressions over process variables where an instance exists', function() {
      expect(tooltipText('timeDate')).to.contain('=dueAt').and.to.contain('The value is evaluated when the timer is created.');
      expect(tooltipText('timeDuration')).to.contain('=reminderAfter').and.to.contain('at once if it has passed');
      expect(tooltipText('timeCycle')).to.contain('=reminderCycle').and.to.contain('evaluated once');
    });


    it('should say that the start event of a process has no variables', function() {
      for (const type of [ 'timeDate', 'timeCycle' ]) {
        const text = tooltipText(type, true);

        expect(text, type).to.contain('The start event of a process has no variables');
        expect(text, type).not.to.contain('process variable holds');
      }
      expect(tooltipText('timeDate', true)).to.contain('=now() + duration("PT1H")');
    });


    it('should say that the start event of a process takes no duration', function() {
      const text = tooltipText('timeDuration', true);

      expect(text).to.contain('The engine takes no duration on the start event of a process');
      expect(text).not.to.contain('=reminderAfter');
    });


    it('should tell the start event of a sub-process which is no event sub-process', inject(function(elementRegistry) {
      expect(isPlainSubProcessStartEvent(elementRegistry.get('TimerStart_SubProcess'))).to.be.true;

      for (const id of [
        'TimerStart_Process',
        'TimerStart_EventSubProcess',
        'TimerStart_EventSubProcessInterrupting',
        'TimerCatch_Literal',
        'TimerBoundary_Interrupting',
        'UserTask_1',
      ]) {
        expect(isPlainSubProcessStartEvent(elementRegistry.get(id)), id).to.be.false;
      }
    }));


    it('should say that a cycle is not repeated where none is offered, and keep its help', function() {
      const text = tooltipText('timeCycle', false, false);

      expect(text).to.contain('A cycle is not repeated on this event');
      expect(text).to.contain('once at most, at the next occurrence');
      expect(text).to.contain('=reminderCycle').and.to.contain('evaluated once');
      expect(text.indexOf('A cycle is not repeated'), 'the warning comes first').to.equal(0);
    });


    it('should say that the engine creates no timer where it creates none', function() {
      for (const type of [ 'timeDate', 'timeDuration', 'timeCycle' ]) {
        const text = tooltipText(type, false, false, false);

        expect(text, type).to.contain('The engine creates no timer for the start event of a sub-process');
        expect(text, type).not.to.contain('ISO 8601');
      }
    });


    it('should show these tooltips on the type an element carries where none is offered', inject(async function(elementRegistry, selection, modeling) {
      await select(elementRegistry, selection, 'TimerCatch_Cycle');
      expect(await valueTooltip()).to.contain('A cycle is not repeated on this event');

      await select(elementRegistry, selection, 'TimerStart_SubProcess');
      expect(await valueTooltip()).to.contain('The engine creates no timer');

      // a cycle which fits has the help alone, until the event becomes interrupting
      const boundary = await select(elementRegistry, selection, 'TimerBoundary_NonInterrupting');
      expect(await valueTooltip()).to.contain('=reminderCycle').and.not.to.contain('not repeated');

      await act(() => modeling.updateProperties(boundary, { cancelActivity: true }));
      await select(elementRegistry, selection, 'TimerCatch_Literal');
      await select(elementRegistry, selection, 'TimerBoundary_NonInterrupting');
      expect(await valueTooltip()).to.contain('A cycle is not repeated on this event').and.to.contain('=reminderCycle');
    }));


    it('should name the time zone a cron expression is read in', function() {
      for (const processStart of [ false, true ]) {
        const text = tooltipText('timeCycle', processStart);

        expect(text).to.contain('in the time zone of the engine');
        expect(text).not.to.contain('UTC');
      }
    });

  });


  describe('undo and redo', function() {

    it('should undo and redo a value change', inject(async function(elementRegistry, selection, commandStack) {
      const event = await select(elementRegistry, selection, 'TimerCatch_Expression');

      await setEditorValue(feelEditor(), 'payoutDeadline');
      expect(timerValue(event, 'timeDate')).to.equal('=payoutDeadline');

      await act(() => commandStack.undo());
      expect(timerValue(event, 'timeDate')).to.equal('=dueAt');

      await act(() => commandStack.redo());
      expect(timerValue(event, 'timeDate')).to.equal('=payoutDeadline');
    }));


    it('should undo a type change', inject(async function(elementRegistry, selection, commandStack) {
      const event = await select(elementRegistry, selection, 'TimerCatch_Expression');

      await act(() => fireEvent.change(typeSelect(), { target: { value: 'timeDuration' } }));
      expect(getTimerDefinitionType(getTimerEventDefinition(event))).to.equal('timeDuration');

      await act(() => commandStack.undo());
      expect(getTimerDefinitionType(getTimerEventDefinition(event))).to.equal('timeDate');
      expect(timerValue(event, 'timeDate')).to.equal('=dueAt');
    }));

  });

});
