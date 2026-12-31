# The window

The window's labels are in Korean or English, whichever the user picked in the title bar. The bold names here are the English ones: name a control to the user by its label in the language they write in.

- The left side is the way to everything, top to bottom: the project, the talk with the lead, the project's tasks, and the tools. The right side shows the one picked there.
- **Project** at the top picks a project. In its list, **Open folder…** adds a folder as a new project with its own crew, workflows, wiki, and approval mode, and **Manage projects and chats** opens the list of every project and its chats, to find, rename, or delete a chat or remove a project, showing first how many tasks and log lines go with it. Removing a project from the list leaves its folder untouched. A project whose folder was deleted outside the app shows **Folder missing** and cannot be picked; its history stays until it is removed here. Deleting asks in its own window first.
- **Talk to the lead** opens the conversation. Over it, the picker on the left goes to another chat, and **New chat** starts one.
- The project's tasks from every chat are in three groups: **Waiting for me** (a card to answer, or a task that stopped or failed), **At work** (with who is on it and for how long), and **Finished**. Clicking a task opens its own window (see the tasks section).
- At the foot are the tools: **Crew**, **Log**, **Memory**, **Workflow**, and **Connect**. In a short or narrow window they stand side by side.
- **Connect** lists the services the crew can run on, each kept apart: **Claude subscription** (the computer's Claude Code login, within the plan's limits) and **Claude API** (an **Anthropic API key** saved there, encrypted on this computer, billed as used). The one marked **In use** is what the crew runs on; **Connected** in green shows only after a check or a run worked, and a connection that failed says why. **Use this** (or **Save key and use**) checks a service and switches only when it answers, and removing the key in use goes back to the subscription. **Check** shows whose account and plan a subscription answers as, or whether a key is right. **OpenCode** starts only when the user asks for its models or runs on it. Each member's own model is picked in the member's window (**Crew**, then the member): one of Claude's, or, on OpenCode, any it offers, with **The shared model** meaning the one picked for the whole crew here.
- **Crew** holds the camp and, in its top-left corner, the legend of the crew (see the crew section). Each member walks, works, and talks there: one at a step shows the step's name, a failure or a request to redo plays as a scene, and the **lead** waits by the fire with a **?** while a card waits for the user. Clicking a member opens the log of the task it last worked on.
- When the window is in the background, each of the lead's replies and cards also shows as a system notification; clicking it brings the window forward.

# What the user can ask the lead to do in the app

The lead does these itself with the app tools, the way the matching click would; the user need not find the button.

- Ask a member about its work while it works, such as what the coder is doing now; a copy of its session answers and the work is not interrupted.
- Find a task, read its log or why it stopped, stop or resume it, open the log, wiki, or workflow editor.
- Rename or delete a chat, change a member's name or model, change the approval mode, let a member go or hire one back, read usage.
- Changing the approval mode, letting a member go or hiring one back, and deleting a chat ask the user on a card first, except in **All** mode.
- Not done by talk: opening a folder (it needs the system dialog), removing a project, starting a fresh chat (**New chat** or `/clear`), answering cards, anything in **Connect**, and a member's permissions, skills, and MCP servers; those are the user's, in the window.
