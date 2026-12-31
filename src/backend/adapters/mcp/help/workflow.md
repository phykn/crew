# Workflows

The lead usually chooses a task's steps itself. A workflow is a saved set of steps for one kind of work (code change, document, research, improvement review), which the lead runs whole when the work calls for it or the user asks. The checks the app adds to a change that has none come from here too: from the code change workflow for code, and from the document workflow for documents.

- Where to change them: the **Workflow** tab on the right edits the steps as nodes. Saving makes a new version of the rules, a step without instructions is not saved, and **Undo** takes the save back. **Discard changes** drops unsaved edits, and **Back to the original** saves the shipped rules as a new version; by talk, `read_workflow` gives those as `shipped`.
- Order is set by links: dragging from the dot under a step to the dot over the next one makes that one start after it. Clicking a link shows an × that cuts it. **Starts after** in the step's settings does the same without dragging.
- A step marked **Send back when it does not pass** decides pass or redo. Redo goes back to the nearest making step linked before it (such as the coder's); after **Max times** redos without a pass, the task goes back to its plan once, when it has one, then stops.
- The code change workflow is the planner's plan and its check by the reviewer, then the coder, then the reviewer and the tester together. When only the user can decide something, the planner asks on a card in the chat.
- A document goes from the writer to the proofreader. An improvement review is the reviewer going through the whole project.
- It can also be changed by talk, such as asking that from now on tests run after the code review.
- Scope: "from now on" applies from the next new task, "this task too" also to the remaining steps of the task under way, and "only this time" to that task alone.
- Rules that loop or point to a missing step are not saved, and the last valid version stays.
