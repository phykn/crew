# crew agents

> Settled 2026-12-31. The lead is the member with the key `interpreter`, and the planner the one with the key `conductor`

| Agent       | Role        | What it does                                                                                                                                                                                                                           | Takes                             | Gives     | Tools                                                |
| ----------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | --------- | ---------------------------------------------------- |
| Lead        | Front desk  | • Answers general questions outside the app<br>• Asked about a member's work, asks that member and passes it on<br>• Asks back when a request is unclear                                                                               | • User                            | • User    | • Choice questions<br>• Ask a member                 |
|             | Hand out    | • Chooses each task's steps and who does them<br>• Adds steps, or sends one back with what to fix, when the result falls short of the user's words<br>• Opens separate tasks for work that can go side by side                         | • User<br>• App (a task's report) | • Workers | • Start a task<br>• Reopen a task                    |
|             | Report      | • Holds each report against the user's own words, then tells the result in words the user follows                                                                                                                                      | • App (a task's report)           | • User    |                                                      |
|             | App help    | • Explains the app's features and use<br>• Changes settings and moves screens for the user<br>• Hands a task stuck by a member who left to another member and resumes it<br>• Undoes a finished task's changes once the user allows it | • User                            | • User    | • App actions                                        |
| Planner     | Plan        | • Finds a large request's goal and scope<br>• Says what each step after it does<br>• Plans again (failure, plan sent back, request changed)<br>• Asks the user, with choices or in free words, what only they decide                   | • Lead                            | • Workers | • Choice questions                                   |
| Researcher  | Gather      | • Finds what is needed on the web, in documents, and in the project                                                                                                                                                                    | • Lead                            |           | • Web search<br>• Read PDF and Office                |
|             | Check       | • Checks that sources are official and current                                                                                                                                                                                         |                                   |           | • Web search                                         |
|             | Report      | • Passes on what it found, with sources                                                                                                                                                                                                |                                   | • Lead    |                                                      |
| Coder       | Write       | • Writes and changes code within the brief<br>• Sent back, fixes only the points raised<br>• Keeps the build working                                                                                                                   | • Lead (brief, points sent back)  |           | • Run commands                                       |
|             | Report      | • Passes on the files it changed                                                                                                                                                                                                       |                                   | • Lead    |                                                      |
| Writer      | Write       | • Writes documents and material within the brief<br>• Sent back, fixes only the points raised                                                                                                                                          | • Lead (brief, points sent back)  |           | • Write PDF and Office<br>• Make charts and pictures |
|             | Report      | • Passes on what it made                                                                                                                                                                                                               |                                   | • Lead    |                                                      |
| Reviewer    | Plan        | • Before big work starts, checks the plan's scope and order                                                                                                                                                                            | • Lead (plan)                     | • Lead    |                                                      |
|             | Scope       | • Checks for features the request did not ask for<br>• Checks for features the request asked for that are missing                                                                                                                      | • Lead (request and result only)  |           | • Compare changes                                    |
|             | Correctness | • Checks the code does what it means to<br>• Checks edge cases and error handling                                                                                                                                                      |                                   |           | • Compare changes                                    |
|             | Structure   | • Checks the coding style<br>• Checks the folder and file layout<br>• Front end: checks the design system<br>• Back end: checks the layered architecture                                                                               |                                   |           | • Compare changes                                    |
|             | Improve     | • Looks at the whole project and suggests what to fix<br>• Changes no code                                                                                                                                                             | • Lead                            | • Lead    |                                                      |
|             | Report      | • Each problem in detail (where, what, how to reproduce, why)<br>• A severity on each (must fix, note)<br>• Sends back if anything must be fixed, passes otherwise                                                                     |                                   | • Lead    |                                                      |
| Proofreader | Scope       | • Checks for content the request did not ask for<br>• Checks for content the request asked for that is missing                                                                                                                         | • Lead (request and result only)  |           | • Read PDF and Office                                |
|             | Correctness | • Checks facts and figures<br>• Checks the parts agree with each other                                                                                                                                                                 |                                   |           | • Web search                                         |
|             | Report      | • Each problem in detail (where, what, why)<br>• A severity on each (must fix, note)<br>• Sends back if anything must be fixed, passes otherwise                                                                                       |                                   | • Lead    |                                                      |
| Tester      | Run         | • Runs the tests<br>• Checks the behavior on the real screen                                                                                                                                                                           | • Lead (request and result only)  |           | • Run commands<br>• Screenshots                      |
|             | Report      | • Each failure in detail (where, output, how to reproduce)<br>• A severity on each (must fix, note)<br>• Sends back if anything must be fixed, passes otherwise                                                                        |                                   | • Lead    |                                                      |
| Images      | Describe    | • Describes screenshots, charts, and photos in words                                                                                                                                                                                   | • Workers                         | • Workers | • View images                                        |
| Librarian   | Record      | • When a task ends, records its report, memories, and changed files in the wiki<br>• Records commits made outside the app                                                                                                              | • App (task ends, commits)        |           | • Run commands (git log)                             |
|             | Tidy        | • Finds clashing, stale, and unlinked documents, and topics with none<br>• Merges documents on the same topic                                                                                                                          |                                   |           |                                                      |

Workers are the planner, researcher, coder, writer, reviewer, proofreader, and tester. Searching, reading, and writing files, reading the wiki, and memory are everyone's, so they are left out.

| Agent       | Skills                                         | Writes        | Starting model |
| ----------- | ---------------------------------------------- | ------------- | -------------- |
| Lead        | brief, lead                                    | Nothing       | Sonnet         |
| Planner     | plan                                           | Output folder | Opus           |
| Researcher  | research                                       | Output folder | Sonnet         |
| Coder       | code, conventions                              | Project       | Sonnet         |
| Writer      | write                                          | Project       | Sonnet         |
| Reviewer    | plan-review, code-review, conventions, verdict | Output folder | Opus           |
| Proofreader | doc-review, verdict                            | Output folder | Sonnet         |
| Tester      | verify, verdict                                | Output folder | Haiku          |
| Images      | image                                          | Output folder | Sonnet         |
| Librarian   | wiki                                           | Wiki only     | Sonnet         |

On OpenCode everyone runs on the one model picked in the Connect tab, unless a member is given its own in its window. A check on a different model than the maker's is less likely to miss the same mistake.

**Talking to a task**

- In a task's window the user talks to whoever works on it: the member at work, or else the maker of its latest change. A copy of its session answers and can only read, so the step under way is not interrupted.
- When the user's words ask for something different, the answer says so and the app adds them to the task, back at the step that makes the change. The checks that covered the old change are made again.
- The lead is told what was said there with the user's next message to it.

**Steps**

- There is no fixed pipeline. The lead chooses each task's steps for the request at hand, from one to several, and may add more while the task is at work.
- The app holds what must not depend on an agent's judgment:
  - A task that changed project files does not finish until someone other than the maker has checked it. What it checks is told from the files that really changed, not from what an agent said.
  - One or two code files: any one check, a test when there is none. More than two: each check of the code workflow, so a code review and a test. Documents: a proofread.
  - A check made before a later change does not cover that change.
  - In one task, only one step at a time changes project files. Work on separate files goes in tasks of its own, side by side.
  - The lead sends one task back at most twice before the user speaks again.
- The user can keep a task's steps as a workflow of their own, from the task's window or by asking the lead, and change, rename, copy, or delete it later. The lead runs a saved workflow whole when the user asks for it or when it was saved for just that kind of work.
- The four workflows the app comes with are samples: the lead borrows steps from them, and the user copies or changes them. They cannot be deleted, since the app takes its added checks from the first two.
  - Code change: plan (planner) → plan review (reviewer) → develop (coder) → code review (reviewer) and test (tester) together
  - Document: write (writer) → doc review (proofreader)
  - Research: research (researcher)
  - Improvement: structure review (reviewer)

**Why**

- Lead: the user's original words go along, so each worker can check the reading against them.
- Plan: work sent back is fixed by its maker. Sent back past the limit, the plan is made again. A task with no plan stops, and the lead tells the user why.
- Copies: a copy has its original's definition, so it needs no approval, and it leaves when the task ends.
- Review and test: the most important steps. A review checks by reading, a test by running.
  - Nothing the request did not ask for is called "missing", and anything added beyond the request is sent back.
  - The maker's own account is not read, only the request and the result, so it cannot lead the check.
  - "Note" is its own severity so small points do not grow the feature.
  - The reviewer's structure rules are the project's own. A taste no rule states is only a "note".
- Write: something that looks better is suggested in the report, not built.
- Images: called when a worker on a text-only model has to deal with a picture.
- Asking a peer: a worker stuck mid-step asks a fellow worker directly, never one at work and never itself.

**Rules**

- There is one lead per chat session. A member needed twice at once works through copies.
- A changed request goes back to the step it is about, or to the task's plan when it has one. A separate request gets a new task.
- Only the coder and the writer change project files.
- Skills and tools never change mid-task. Only the user changes them.
- Each step may be sent back a set number of times. Past it, or sent back again with nothing changed, the planner plans again once when the task has a plan. Past it again, or without a plan, the task stops and the user is told.
- A failed run is tried again after a wait.

**Memory**

- Each agent remembers what only it needs on its next run: tastes the user told it, commands that work in this project.
- Memory is one file per agent, `.crew/memory/<agent>.md` at the project root. A copy uses its original's.
- Kept: when the user states a taste or a way of working, when sent back or corrected, when a command or a workaround is found to work
- Not kept: progress that matters only to this task. A line is never written twice, and a wrong one is fixed.
- Tidied just before handing back.
- Facts about the project go in the wiki, not memory.

**Wiki**

- Follows Karpathy's LLM Wiki: sources stay as they are, only the librarian writes the wiki, and every new source is taken in.
- Sources: each agent's memory, the project files, commit messages, and task reports. The librarian only reads them.
- The wiki is one file per document in `.crew/wiki/` at the project root, linked with `[[title]]`. The links are the graph.
- `index.md` (each document's link and first line) and `log.md` (the change log) are made by the app. Other agents get the list on each run.
- The librarian runs apart from tasks: when a task ends, and at start when commits were made outside the app. A project opened the first time only marks the current commit and reads no history.
- Other agents only read the wiki, and put what is worth keeping in their handback.
- The user reads it on screen and may edit the files directly.

**Not settled yet**

- Reasoning effort
- Whether to show the user what agents said to each other
