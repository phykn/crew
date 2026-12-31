# How crew runs OpenCode

crew runs on the [OpenCode](https://opencode.ai) you already use, with your own config: its providers, logins, skills, MCP servers, and plugins.

## Which OpenCode

- crew works with OpenCode 1.18, 1.19, and 2.2, the versions its guard was checked against. OpenCode 2 has no Windows build.
- It finds the program on its own, or takes the path you enter in **Connect → OpenCode → Set where OpenCode is**.
- With no OpenCode installed, or another version, it uses the OpenCode 1 it carries.
- The first time, OpenCode may take a few minutes to get ready.

## Picking a model

In **Connect → OpenCode**, press **Show the models I can use** (this starts OpenCode; the first time can take a few minutes), select a model, and choose **Use this**. The list holds the models that can call tools, local ones first, and shows each one's provider and whether it reads images. A hosted model sends your prompts and attachments to its provider.

Everyone runs on that model unless you give a member one of its own, under **Who runs on which model** in the same tab or in the member's window. A check on a different model than the maker's is less likely to miss the same mistake. A member's own model may come from another provider, as long as OpenCode is signed in to it.

## What the guard checks

Every tool call OpenCode makes for a member goes through crew's guard first, its own tools and your MCP servers alike.

- **OpenCode 1** does not ask about a shell command that only changes folder (such as `cd . > file`) or about a custom tool, so crew adds a plugin that brings those to the guard too.
- **OpenCode 2** has no such hook. crew offers only the tools known to ask, and gives members its own shell, which brings every command to the guard. It does not run where you saved "always allow" answers for the project in OpenCode 2, since those come before the guard.
- **Your plugins** run inside OpenCode, where the guard cannot see them. The Connect tab names them.
- **A project's own OpenCode config** is not read, since it could change what the guard relies on.

## Skills, servers, and history

- MCP servers and skills you set up in OpenCode or OpenWork show in each member's permissions, off until you turn them on.
- crew's runs are removed from your OpenCode history when you delete their session.
