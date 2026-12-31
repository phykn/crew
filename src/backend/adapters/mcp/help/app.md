# The window

The window's labels are in Korean or English, whichever the user picked in the title bar. The bold names here are the English ones: name a control to the user by its label in the language they write in.

- Top bar: **Project** picks a project; **Open folder…** adds a folder as a new project with its own crew, workflows, wiki, and approval mode. **Session** picks a session; **New session** opens one; the explorer button at the right end of the bar (**Explorer**) deletes sessions or removes projects from the list, showing first how many tasks and log lines go with them. Removing a project from the list leaves its folder untouched. A project whose folder was deleted outside the app shows **Folder missing** and cannot be picked; its history stays until it is removed here. Deleting asks in its own window first.
- Left: the project's work as a list. **Talk to the lead** at the top opens the conversation; under it are the project's tasks from every session, in three groups: **Waiting for me** (a card to answer, or a task that stopped or failed), **At work** (with who is on it and for how long), and **Finished**. Clicking a task opens its own window.
- Right: the **Chat**, **Log**, **Memory**, **Connect**, **Crew**, and **Workflow** tabs, each an icon with its name under it. A dot on **Chat** means a card waits for the user's answer.
- **Chat** shows the talk with the lead, or the window of the task picked on the left (see the tasks section).
- **Connect** lists the services the crew can run on, each kept apart: **Claude subscription** (the computer's Claude Code login, within the plan's limits) and **Claude API** (an **Anthropic API key** saved there, encrypted on this computer, billed as used). The one marked **In use** is what the crew runs on; **Connected** in green shows only after a check or a run worked, and a connection that failed says why. **Use this** (or **Save key and use**) checks a service and switches only when it answers, and removing the key in use goes back to the subscription. **Check** shows whose account and plan a subscription answers as, or whether a key is right. **OpenCode** starts only when the user asks for its models or runs on it. **Who runs on which model** at the bottom picks each member's model: one of Claude's, or, on OpenCode, any it offers, with **The shared model** meaning the one picked for the whole crew.
- **Crew** holds the camp and, in its top-left corner, the legend of the crew (see the crew section). Each member walks, works, and talks there: one at a step shows the step's name, a failure or a request to redo plays as a scene, and the **lead** waits by the fire with a **?** while a card waits for the user. Clicking a member opens the log of the task it last worked on.
- When the window is in the background, each of the lead's replies and cards also shows as a system notification; clicking it brings the window forward.

# What the user can ask the lead to do in the app

The lead does these itself with the app tools, the way the matching click would; the user need not find the button.

- Ask a member about its work while it works, such as what the coder is doing now; a copy of its session answers and the work is not interrupted.
- Find a task, read its log or why it stopped, stop or resume it, open the log, wiki, or workflow editor.
- Rename or delete a session, change a member's name or model, change the approval mode, let a member go or hire one back, read usage.
- Changing the approval mode, letting a member go or hiring one back, and deleting a session ask the user on a card first, except in **All** mode.
- Not done by talk: opening a folder (it needs the system dialog), removing a project, starting a fresh session (**New session** or `/clear`), answering cards, anything in **Connect**, and a member's permissions, skills, and MCP servers; those are the user's, in the window.
