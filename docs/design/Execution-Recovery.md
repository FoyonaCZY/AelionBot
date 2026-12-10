# Execution recovery and plan state

## Completion blockers

`ExecutionLedger` records every tool execution of a task. Failed reads, plan/goal control updates and command results stay in the audit history but are not blockers: they leave no unfinished side effect behind. A failed write or other side-effecting operation, or one whose outcome is unknown, stays a blocker until the same target (or every file a failed patch touched) later succeeds; the ledger settles that on its own.

Since v0.62 a blocker no longer holds a run hostage. When the model answers with blockers it has not seen yet, the run shows it the list once (`unresolvedFailures`) and then accepts its answer, which fixes them or says why they do not matter. Claude 5 models, which check their own work unprompted, are not reminded. A failed delivery (`design_publish`, `message_attach`) is the exception: it is a plain fact about the finished work, so for every model it holds the answer until a delivery succeeds, and the run fails after three attempts. There is no tool to mark a failure resolved, goal completion and delegation receipts no longer wait for a clean ledger, and runs never fail just because a blocker remained. Every tool result carries its `executionId`, which plan steps, goals and receipts cite as evidence.

Plan steps still require actual successful task execution evidence. Goal completion still checks its checklist, evidence ownership and unfinished background processes.

## Plan revisions

`task_update` and `plan_update` update the same checklist. A stale conflicting submission returns `PLAN_REVISION_CONFLICT` with `details.currentPlan`, allowing the model to merge against the real current revision. An identical retry of the immediately preceding successful submission returns the existing plan without incrementing its revision.

Successful plan updates supersede old failed plan submissions within the same task history, including legacy entries whose target hashes differed because the arguments changed. This does not resolve unrelated file or command failures.
