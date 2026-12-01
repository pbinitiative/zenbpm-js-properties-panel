/**
 * The `bpmn:TimerEventDefinition` of the element, or `undefined` if it has
 * none.
 */
export declare function getTimerEventDefinition(element: any): any;
/**
 * Which of timeDate / timeCycle / timeDuration the timer event definition
 * carries, or `undefined` if none is set yet.
 */
export declare function getTimerDefinitionType(timerEventDefinition: any): string | undefined;
/**
 * Whether the element is the start event of a process itself, as opposed to
 * that of an event sub-process. The engine creates its timer when the process
 * is deployed, where no process instance and so no variables exist.
 */
export declare function isProcessStartEvent(element: any): boolean;
/**
 * Whether the element is the start event of a sub-process which is no event
 * sub-process: an embedded sub-process, a transaction or an ad-hoc
 * sub-process. A timer there is no valid BPMN, and bpmn-js offers none, but a
 * model drawn elsewhere may carry one. The engine creates no timer for it:
 * the sub-process starts at once.
 */
export declare function isPlainSubProcessStartEvent(element: any): boolean;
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
export declare function isTimerDefinitionTypeSupported(type: string, element: any): boolean;
/**
 * Where the timer whose value a tooltip describes stands.
 */
export interface TimerValueTooltipOptions {
    /** the start event of a process: no variables to read, and no duration */
    processStart?: boolean;
    /** false for a type the model carries where it is not offered */
    supported?: boolean;
    /** false where the engine creates no timer at all (isPlainSubProcessStartEvent) */
    timerCreated?: boolean;
}
/**
 * What the value of a timer may be, with examples. The start event of a
 * process is told apart: its expression has no variables to read, and the
 * engine takes no duration there. So is a type the model carries on an
 * element where it is not offered: the tooltip says what the engine makes of
 * it.
 */
export declare function getTimerValueTooltip(timerDefinitionType: string, translate: (text: string) => string, { processStart, supported, timerCreated }?: TimerValueTooltipOptions): any;
/**
 * Entries of the timer group: the type of the timer, and its value once a type
 * is chosen. Empty for an element without a timer event definition.
 */
export declare function TimerProps(element: any): any[];
