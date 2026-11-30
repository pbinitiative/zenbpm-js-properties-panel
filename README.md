# @pbinitiative/zenbpm-js-properties-panel

A [bpmn-js](https://github.com/bpmn-io/bpmn-js) properties panel provider that adds **ZenBPM-specific element properties** to the standard [bpmn-js-properties-panel](https://github.com/bpmn-io/bpmn-js-properties-panel).

It reads and writes ZenBPM extension elements (defined by [`@pbinitiative/zenbpm-bpmn-moddle`](https://github.com/pbinitiative/zenbpm-bpmn-moddle)) directly inside the BPMN XML, keeping diagrams portable and engine-ready.

---

## Properties added

| Element | Property group | Fields |
|---|---|---|
| Business Rule Task | **Implementation** | Implementation type (DMN decision / Job worker) |
| Business Rule Task — DMN decision | **Called decision** | Decision ID, Binding (latest/version tag), Version tag*, Result variable |
| Business Rule Task — Job worker | **Task definition** | Type, Retries |
| Service / Script / Send Task, Message Intermediate Throw Event | **Task definition** | Type, Retries |
| Call Activity | **Called element** | Process ID, Binding (latest/version tag), Version tag* |
| Call Activity / Sub-process | **Business key** | Override business key, Business key expression (FEEL) |
| User Task | **Task definition** | Type |
| User Task | **Assignment** | Assignee (FEEL), Candidate groups (FEEL), Candidate users (FEEL), Due date (FEEL), Follow-up date (FEEL), Priority (FEEL-optional) |
| User Task | **Zen Form** | *Design Form* button (opens form designer) |
| All applicable tasks + Sub-process + Events | **Input mapping** | Source expression (FEEL), Target variable |
| All applicable tasks + Sub-process + Events | **Output mapping** | Source expression (FEEL), Target variable |
| Multi-instance elements | **Multi-instance** | Input collection, Element variable, Output collection, Output element, Completion condition |
| Sequence flows / boundary events | **Condition** | Condition expression (FEEL) |
| Service / Send / User Task, Business Rule Task — Job worker with a Type, Message Intermediate Throw Event (none of them multi-instance), Start Event directly under the process, and any element that has listeners | **Execution listeners** | Event type (Start / End; End only on a start event), Type, Retries per listener, and Retry backoff for a listener which came with one (*Create* adds a listener behind the ones there; the delete button of a listener removes it) |
| Timer events (Start Event, Intermediate Catch Event, Boundary Event) | **Timer** | Type (Date / Duration / Cycle), Value (static or FEEL) |
| Process | **Version tag** | Tag value |
| Message catch events (Intermediate Catch Event, Boundary Event), Start Event in event sub-process | **Message** | Subscription correlation key (FEEL) |
| Any element | **Extension properties** | Key/value pairs (`name` / `value`) |

> The **Execution listeners** group follows the engine. On an element whose own work is one job, the engine runs the `start` listeners, then that job, then the `end` listeners, each listener as a job of its own and the listeners of one event type in the order of the list. A start event directly under the process takes `end` listeners only. Type, Retries and Retry backoff are literals. A business rule task runs listeners once its task definition names a Type and the task names no decision, which the engine would call instead.
>
> A listener can be created nowhere else, and each of these is flagged with what to do about it: a missing Type, a FEEL expression, retries or a retry backoff the engine cannot read, two listeners of one event type with the same Type, an event type the element does not take, and an element without an outgoing sequence flow. A listener where the engine runs none, such as one on a multi-instance activity, on a business rule task which calls a decision or on a start event moved into a sub-process, is still listed, with that one reason whatever its fields hold, so that it can be removed. A listener on the process itself, which the engine ignores and deploys, is listed with a note saying so and is not flagged. An event type the engine does not know, which it compares as written, is shown as the model writes it, in quotes (`"End"`). Each flagged listener is marked in the list (⚠). A group with a flagged listener is marked, and opens by itself when its element is selected; from then on it stays as the user leaves it, also while the flagged values are corrected.
>
> The group lists what the engine reads: the listeners of every `executionListeners` element of the element, in the order of the model, and on a pool the listeners of its process. Behind them it lists the listeners the engine reads nowhere and refuses the model for, each with that reason and nothing to edit, so that it can be removed: the task listeners of a `taskListeners` element, as a Camunda 8 model carries them on a user task, and an execution listener directly in the extension elements, outside an `executionListeners` element, which is where Camunda 7 writes one. Such an execution listener on the process is ignored by the engine and listed with a note. A listener nested anywhere deeper is not listed. The panel offers no retry backoff to enter; a listener which came with one shows it, so that it can be corrected or cleared.

> \* The **Version tag** text field only appears when you select *Version tag* from the **Binding** dropdown. The Binding dropdown has two options: *Latest* (always use the newest deployed version) and *Version tag* (use a specific version identified by a tag string).

> A Message Intermediate Throw Event is executed as a job, like a Send Task, so it shows **Task definition** instead of the stock **Message** group (global message reference).

> The **Timer** group keeps the stock Type select and turns the Value into a field which is either static or a FEEL expression: a value starting with `=` (`=dueAt`, `=date and time(sentAt) + duration("P3D")`) is evaluated by the engine against the variables of the process instance when the timer is created, any other value (`PT15M`, `R3/PT10S`, a cron expression) is a literal. The `=` is stored with the value, as the body of `bpmn:timeDate` / `bpmn:timeDuration` / `bpmn:timeCycle`. A type is offered where it makes sense on the element, by the rules of Camunda 8:
>
> | Timer event | Date | Duration | Cycle |
> |---|---|---|---|
> | Start Event of a process | ✓ | – | ✓ |
> | Start Event of an event sub-process, interrupting | ✓ | ✓ | – |
> | Start Event of an event sub-process, non-interrupting | ✓ | ✓ | ✓ |
> | Intermediate Catch Event (also behind an event-based gateway) | ✓ | ✓ | – |
> | Boundary Event, interrupting | ✓ | ✓ | – |
> | Boundary Event, non-interrupting | ✓ | ✓ | ✓ |
>
> A duration needs a moment to be measured from, which the start event of a process, whose timer is created with the deployment, does not have: the engine refuses one there. A cycle needs an event which can fire more than once: an intermediate catch event lets its token go on with the first occurrence, an interrupting boundary event ends its activity with it and an interrupting start event of an event sub-process the enclosing scope. The engine takes a cycle there all the same, but creates one timer, for the next occurrence, and does not repeat it. No type is offered on the start event of a sub-process which is not an event sub-process (an embedded sub-process, a transaction, an ad-hoc sub-process): a timer there is no valid BPMN and the engine creates none. A type the model already carries where it is not offered stays in the select until another one is chosen, and the tooltip of the Value says what the engine makes of it. On the start event of a process the tooltip also says that an expression has no variables to read.

---

## Installation

```bash
npm install @pbinitiative/zenbpm-js-properties-panel
# or
pnpm add @pbinitiative/zenbpm-js-properties-panel
```

### Peer dependencies

The following packages must already be present in your project:

```bash
npm install bpmn-js bpmn-js-properties-panel @bpmn-io/properties-panel
```

---

## Usage

Import the provider module and add it to your `bpmn-js` / `bpmnlint` modeler alongside the standard properties panel.

```js
import BpmnModeler from 'bpmn-js/lib/Modeler';
import { BpmnPropertiesPanelModule, BpmnPropertiesProviderModule } from 'bpmn-js-properties-panel';
import { ZenBpmPropertiesProviderModule } from '@pbinitiative/zenbpm-js-properties-panel';

// ZenBPM moddle descriptor — required so bpmnFactory knows the zenbpm:* types
import ZenbpmModdle from '@pbinitiative/zenbpm-bpmn-moddle';

const modeler = new BpmnModeler({
  container: '#canvas',
  propertiesPanel: { parent: '#properties' },
  additionalModules: [
    BpmnPropertiesPanelModule,
    BpmnPropertiesProviderModule,
    ZenBpmPropertiesProviderModule,   // ← add this
  ],
  moddleExtensions: {
    zenbpm: ZenbpmModdle,             // ← and this
  },
});
```

> **Note:** The moddle extension (`moddleExtensions: { zenbpm: ZenbpmModdle }`) is required. Without it, `bpmnFactory` will not recognise the `zenbpm:*` types and extension elements will not be created or read correctly.

---

## Zeebe / Camunda 8 file compatibility

The ZenBPM moddle is a fork of the [Zeebe moddle](https://github.com/camunda/zeebe-bpmn-moddle). The element structures are compatible:

| Engine | Namespace URI |
|---|---|
| Zeebe / Camunda 8 | `http://camunda.org/schema/zeebe/1.0` |
| ZenBPM | `http://zenbpm.pbinitiative.org/1.0` |

The package exports a **`normalizeZeebeXml`** utility that rewrites the namespace before import. Call it once, immediately before passing XML to `modeler.importXML()` — no other changes are needed:

```ts
import BpmnModeler from 'bpmn-js/lib/Modeler';
import { ZenBpmPropertiesProviderModule, normalizeZeebeXml } from '@pbinitiative/zenbpm-js-properties-panel';
import ZenbpmModdle from '@pbinitiative/zenbpm-bpmn-moddle';

const rawXml = await fetchMyBpmnFile();

await modeler.importXML(normalizeZeebeXml(rawXml));
```

> **Note:** The transformation is purely textual (a namespace URI string replacement and rewrite `zeebe` namespace to `zenbpm`). It does not validate the XML or change element names, attributes, or the diagram layout. It is safe to call on any BPMN string, including files that already use the `zenbpm` namespace (they are returned unchanged).

---

## Zen Form designer integration

The **Design Form** button in the *Zen Form* group dispatches a native DOM `CustomEvent` that your application can listen to:

```js
document.addEventListener('bpmn-open-form-designer', (event) => {
  const { elementId, value } = event.detail;
  // elementId — the BPMN element id
  // value     — current form JSON (raw string), empty if not yet set
  openMyFormDesigner(elementId, value);
});
```

To write the result back, store the form JSON as a FEEL string literal in the `ZEN_FORM` input mapping parameter (`source: ="<json>"`).

---

## License

MIT
