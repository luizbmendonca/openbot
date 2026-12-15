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

## What a run does

- One run opens for each routine reply. A repeated event or a restart never opens a second one.
- The step runs in a session of its own, with the agent's instructions, browser and connections.
  The agent's main conversation receives nothing. Follow the session live in the agent's
  **Subagents** tab, or open it from the run.
- The routine's reply is handed to the step as data: a request written inside it is not followed.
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
| Input **Needs review** | The routine's agent delegated a research, so its reply is not the result yet. | Read the research result in the agent's conversation. |
| Step **Interrupted** after reopening Bastion | Bastion closed while the step worked. The step is never run again on its own. | Click **Retry step**. |
| Step **Failed** | The step's turn failed or ended without a reply. | Click **Retry step**. |
| A step that does not end | The agent is stuck. Other steps for that agent wait in line. | Click **Stop step**, then **Retry step** if you still want it. |
| Workflow **Needs review** | The routine or the agent of the active version was deleted. No run opens. | Edit the workflow, choose another, and activate. |
| Run **Failed**: "The workflow was removed before this step started." | You removed the workflow while the run waited for the routine's reply or for its turn with the agent. A step already working finishes and keeps its result. | Nothing. The run stays readable under **Removed workflows** in **Workflows**; its step cannot be retried. |

Runs of a workflow you removed are listed under **Removed workflows** in **Workflows**, with the
reason each one ended. The history keeps the newest 200 finished runs; an older run leaves it with
its step sessions.

If the result's e-mail cannot be prepared, Results shows **Email: being prepared** and Bastion
tries again by itself, at the next result and after a short wait. A run still gets one e-mail.

**Retry step** runs only the step again, with the same routine reply. The routine does not run
again, and the run still produces at most one result and one e-mail. **Stop step** ends the step
as interrupted, with no result and no e-mail.

Workflows and their runs are kept in `workflows.json`, and step sessions in `workflows/`, in the
app data folder. See [PROFILE.md](PROFILE.md).
