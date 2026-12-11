/**
 * The skip button's lines in the log (`[skip] …`): what was found for a file,
 * when an offer went up, and why it was or was not taken by itself.
 *
 * "The button came and nothing happened" has a dozen causes that look the same
 * from the chair — a switch that is off, a press a moment earlier, a result
 * that arrived late, a seek — and a report has to say which. Always written
 * (`console.log`, which the report's ring keeps), a handful of lines per file:
 * the callers write on a change, never per position report.
 *
 * No file names: times and reasons only, so a line can be pasted anywhere.
 */
export function skipLog(line: string): void {
  console.log(`[skip] ${line}`);
}
