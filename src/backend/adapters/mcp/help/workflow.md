# Workflows

The lead makes a workflow for each task itself, choosing its steps for the request. A set of steps worth using again can be saved, and the lead then runs it whole when the user asks for it; it may suggest one that fits, but never picks it by itself. The four that come with the app (code change, document, research, improvement review) are samples to copy or borrow from; they can be changed but not deleted. The checks the app adds to a change that has none come from them: from the code change workflow for code, and from the document workflow for documents.

- Saving one: **Save as workflow** in a task's window keeps the steps the lead chose for it, with a name and what it is for; asking the lead to save how a task was done does the same (`save_workflow`). **Save as** in the workflow editor makes a copy of the one that is open, edits included.
- Finding them: the picker in **Workflow** lists **Saved workflows** first, then **Samples**. A saved one can be renamed and deleted there. Tasks already started keep their steps.
- Where to change them: **Workflow** edits the steps as nodes. Saving makes a new version of the rules, a step without instructions is not saved, and **Undo** takes the save back. **Discard changes** drops unsaved edits, and **Back to the original sample** saves the shipped rules as a new version; by talk, `read_workflow` gives those as `shipped`.
- Order is set by links: dragging from the dot under a step to the dot over the next one makes that one start after it. Clicking a link shows an × that cuts it. **Starts after** in the step's settings does the same without dragging.
- A step marked **Send back when it does not pass** decides pass or redo. Redo goes back to the nearest making step linked before it (such as the coder's); after **Max times** redos without a pass, the task goes back to its plan once, when it has one, then stops.
- The code change workflow is the planner's plan and its check by the reviewer, then the coder, then the reviewer and the tester together. When only the user can decide something, the planner asks on a card in the chat.
- A document goes from the writer to the proofreader. An improvement review is the reviewer going through the whole project.
- It can also be changed by talk, such as asking that from now on tests run after the code review.
- Scope: "from now on" applies from the next new task, "this task too" also to the remaining steps of the task under way, and "only this time" to that task alone.
- Rules that loop or point to a missing step are not saved, and the last valid version stays.
