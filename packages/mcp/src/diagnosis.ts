import type { Again, Diagnosis } from "@bugfork/contract";

/** Whether one change is enough for the requests that come after. */
function next(again: Again | undefined): string {
  if (!again) return "";
  if (again.errorOn) return ` It does not last: without a restart, the same error comes back on request ${again.errorOn}. Something makes the value wrong again on every request: fix that, not only this line.`;
  return again.statuses.every(s => s >= 200 && s < 400) ? " It stays fixed: the same request worked twice more without a restart."
    : ` The same request sent again answered HTTP ${again.statuses.join(" and ")}, not the same error.`;
}

/** What the diagnosis found, in a few lines. It says what was tried and what was not proven. */
export function diagnosisSummary(d: Diagnosis | undefined): string | undefined {
  if (!d) return;
  const at = (p: { function: string; file: string; line: number }) => `${p.function} (${p.file}:${p.line})`;
  const copy = d.comparedWith === "no-history" ? "the copy without the earlier requests" : "the developer's environment";
  if (d.cause) {
    const { variable, failing, working, sameAnswer } = d.cause;
    if (variable === "the machine's memory") {
      return `${at(d.cause)}: the request was paused on this line and the machine was given ${working} instead of ${failing}. The same request then worked. The code asks for more memory than this machine has.${next(d.cause.again)}`;
    }
    return `${at(d.cause)}: ${variable} is ${failing} here and ${working} in ${copy}. Changing only that value in the paused request made it work`
      + (sameAnswer !== false ? ", with the same answer as the working copy." : ", but the answer is not the working copy's: it may only avoid the error.")
      + next(d.cause.again) + " Fix why the value is wrong, or how this line handles it.";
  }
  if (!d.comparedWith) return `The first error is thrown at ${at(d.where)}. There was no working copy to compare with.`;
  const split = d.frames.find((f) => f.reached);
  const versions = d.node.working && d.node.working !== d.node.failing ? ` The failing copy runs Node ${d.node.failing}, the working one ${d.node.working}.` : "";
  const differ = d.frames.some((f) => f.differences.length);
  return `The first error is thrown at ${at(d.where)}.${split ? ` Both copies reach ${at(split)}, and only ${copy} gets past it.` : ""}`
    + (differ ? " No single value that differs there explains it." : " The variables are the same in both, so the difference is in what the code runs on.") + versions;
}
