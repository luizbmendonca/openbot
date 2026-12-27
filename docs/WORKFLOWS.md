# Workflows

A workflow continues the work after a routine replies: another agent receives the routine's reply
with your request, and what it answers is kept in Results. Open **Workflows** and **Results** from
the side menu at the left edge of the window.

Workflows run only while Bastion is open. A routine reply that arrives while it is closed does not
start a run, and nothing is caught up later.

## Create and activate

1. In **Routines**, click **Use in workflow** on a routine, or click **New workflow** in
   **Workflows** and choose the routine.
2. In **Ask the agent**, choose the agent and write the request.
3. Tick **Send the result by email** if you want each result in your own Gmail (connect it in
   **Email** first, or later: results wait until it is connected).
4. Read **What this workflow will do**, then click **Activate**.

Activating freezes that version. Editing afterwards makes a draft: the active version keeps running
until you activate again, and a run already open ends on the version it started on. **Pause** stops
new runs; a run already open goes on.

The workflow only observes the routine. It never triggers it, and the routine keeps its own
conversation, schedule and e-mail. Any run of the routine counts: by hand, on schedule or from its
webhook.

## Wait for several routines

A workflow can wait for two or more routines (up to 8) and call its step once all of them
replied. In the editor, click **+ Add routine** under the first routine. Each routine must run once
a day at one fixed time (not at intervals, at random times, or only by hand), and not have ended.

The **Wait for all** block sets:

- **Reference time zone**: the day a round belongs to is read in this zone. By default it is the
  first routine's zone.
- **Deadline**: a time of day in that zone. A round still missing a reply at the deadline shows as
  incomplete. By default it is the latest routine time plus an hour.

The block previews the next round, for example "Next round: Mon, Dec 21 — “Prices” 07:00,
“Stock” 08:00 · deadline 09:00". It warns when a routine runs at or after the deadline, or when the
routines do not run on the same days (a round opens only on the days they share). It refuses to
activate when they never share a day, or when the deadline is at or before the first time. It checks
the whole next year: a clock change (daylight saving time) in one of the zones can move a routine
past the deadline, or the first time past it, only part of the year. It also warns when a clock
change leaves a routine with no run on a date of the reference zone (no round opens that day) or
with two (only the first counts; the other is only recorded on the round).

**Rounds.** Each day all the routines run, one round opens at the first scheduled time, even if no
routine replied yet: it shows "Round Dec 21 · 0 of 2". Each routine's reply for that day fills its
source; the last one queues the step at once, and the step receives every reply of the round once,
in the order of the definition, each marked as data with its routine, occurrence and scheduled time.
A round gives at most one step session, one result and one e-mail.

- Only the routine's scheduled run for that day counts (the very slot the round expects of it),
  including a missed run that its policy runs late (**latest**, or **Run now** for **ask**). A reply
  from another day never fills it, and a run started elsewhere by hand or from a webhook does not
  count.
- While a reply is missing the round shows "1 of 2 — missing “Stock”". A missing reply never reads
  as an empty one.
- After the deadline the round shows **Incomplete**. A reply that still arrives releases the step,
  once. **Close without step** ends it with no step and no e-mail.
- When the next round opens, a round still incomplete is archived: no step, no e-mail. **Results**
  lists it as incomplete, and the last complete result stays listed below it.
- A reply that reaches a round already ready, closed or archived is only recorded on the round.
  So is a reply whose routine was already working when the round was closed or archived: the run
  shows it, but it does not count ("1 of 2" stays) and no step runs.
- **Run again** on a source that failed, or that never arrived although its time passed, triggers
  that routine once, by hand; its reply counts for that round. It is offered only while the round is
  open and nothing of that routine is on its way; for a source that never arrived, from three
  minutes after the routine's time. The workflow never triggers a routine by itself.
- If a routine's time is changed during a round, its run at the new time counts for that round: the
  source shows **Scheduled** at the new time, and **Run again** waits for it. A new time that had
  already passed when it was changed shows **Not run**, and a routine that no longer runs that day
  shows **Not scheduled**; both offer **Run again**. A routine whose agent was deleted, that was
  deleted, or whose schedule ended shows that instead, without **Run again**.
- With Bastion closed at a routine's time, its source shows **Missed while Bastion was closed** with
  what its missed-run policy does: **skip** leaves it missing, **latest** runs only the most recent
  missed run, **ask** waits for your answer in **Routines**. Days on which no round opened because
  Bastion was closed show as a gap on the next round. Nothing is caught up.
- A round finishes on the version it opened with. **Pause** stops new rounds; an open one goes on.
  A workflow that asks for review closes its open round without the step.

## What a run does

- With one routine, one run opens for each routine reply. A repeated event or a restart never opens a
  second one. With several routines, one round opens per day (see "Wait for several routines").
- The step runs in a session of its own, with the agent's instructions, browser and connections.
  The agent's main conversation receives nothing. Follow the session live in the agent's
  **Subagents** tab, or open it from the run.
- The routine's reply is handed to the step as data: a request written inside it is not followed.
- When the routine's agent delegates a research, the input shows **Waiting for research** and links
  to it (**Open research**). The input is ready once the research ended and the agent answered with
  its result. The step receives that answer with the findings, their sources and what is pending.
- The step's agent can delegate a research too, always to a temporary helper. Its session ends, the
  step shows **Waiting for research**, and other steps of that agent run meanwhile. When the
  research ends, a second session of the same attempt answers with the findings and their sources.
  That answer is the result: nothing is sent before it, and the agent's conversation receives
  neither the research nor the answer. **Stop step** also cancels the research.
- The agent's final message is the result. It appears in **Results**, with links to the routine's
  reply and to the step session.
- With **Send the result by email**, the result is sent once per run and its receipt shows on the
  run and in Results. If Bastion closes while sending, the e-mail shows as uncertain and is checked
  in Gmail before anything is sent again.

## When something goes wrong

| What you see | What happened | What to do |
| --- | --- | --- |
| Input **Failed** | The routine's turn failed, was interrupted or cancelled, or left no reply. The step does not run. | Trigger the routine again. |
| Input **Failed**: "The routine's request is no longer in its agent's queue…" | When Bastion reopened, the routine's request was gone from its agent's queue, so its reply can no longer be read. The step does not run. | Trigger the routine again. |
| Input **Failed**: "The routine's agent was deleted before it replied." | The agent of the routine was deleted while the run waited for its reply. The step does not run. | Choose another agent for the routine and trigger it again. |
| Input **Needs review**: "The delegated research ended partial…" | Part of what was asked is still pending. The step does not run by itself. | Click **Continue with partial result** (Results and the e-mail then say it is partial), or run the routine again. |
| Input **Failed**: "A research this result depends on was cancelled" or "was interrupted" | The research ended without a result. The step does not run. | Run the routine again: with **Run again** in a round, otherwise its next reply starts a new run. |
| Step **Interrupted** after reopening Bastion | Bastion closed while the step worked. The step is never run again on its own. | Click **Retry step**. |
| Step **Failed** | The step's turn failed or ended without a reply. | Click **Retry step**. |
| Step **Failed** or **Needs review** after a research | The research the step delegated was cancelled, interrupted or left nothing to use; or it ended partial and waits for you. | Click **Retry step** (the whole step runs again), or **Continue with partial result**. |
| A step that does not end | The agent is stuck. Other steps for that agent wait in line. | Click **Stop step**, then **Retry step** if you still want it. |
| Workflow **Needs review** | The routine or the agent of the active version was deleted. No run opens. | Edit the workflow, choose another, and activate. |
| Workflow **Needs review**: "A routine this workflow waits for no longer runs once a day at one time." | A routine of a workflow that waits for several was changed to several times, intervals or random times, or its schedule ended. No round opens, and an open one is closed. | Change the routine's schedule, or choose another and activate. |
| Workflow **Needs review**: "The routines this workflow waits for can no longer meet in a round…" | A routine's schedule changed so the routines never run on the same day, or the deadline is no longer after the first scheduled time; or the saved round settings cannot be read. No round opens, and an open one is closed. | Change the routines' schedules, or edit the zone and deadline and activate. |
| Round **Incomplete** | A routine had not replied at the deadline. | Wait (a late reply still counts until the next round opens), **Run again** the missing routine, or **Close without step**. |
| Source **Run again did not start** | The routine could not be triggered, or Bastion closed before it was. Nothing ran. | Click **Run again**. |
| Run **Failed**: "The workflow was removed before this step started." | You removed the workflow while the run waited for the routine's reply or for its turn with the agent. A step already working finishes and keeps its result. | Nothing. The run stays readable under **Removed workflows** in **Workflows**; its step cannot be retried. |

Runs of a workflow you removed are listed under **Removed workflows** in **Workflows**, with the
reason each one ended. The history keeps the newest 200 finished runs, and the last complete result
of each workflow however many runs follow it; an older run leaves it with its step sessions.

If the result's e-mail cannot be prepared, Results shows **Email: being prepared** and Bastion
tries again by itself, at the next result and after a short wait. A run still gets one e-mail.

**Retry step** runs only the step again, with the same routine reply. The routine does not run
again, and the run still produces at most one result and one e-mail. **Stop step** ends the step
as interrupted, with no result and no e-mail.

Workflows and their runs are kept in `workflows.json`, and step sessions in `workflows/`, in the
app data folder. See [PROFILE.md](PROFILE.md).
