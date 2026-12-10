<h1 align="center">crew</h1>

<p align="center"><b>Tell one interpreter what you need. A team of AI agents does the work, and you watch them in a pixel camp.</b></p>

<p align="center">
  <img src="https://img.shields.io/badge/Electron-45-47848F" alt="Electron">
  <img src="https://img.shields.io/badge/React-19-61DAFB" alt="React">
  <img src="https://img.shields.io/badge/Claude_Agent_SDK-0.3-D97757" alt="Claude Agent SDK">
  <img src="https://img.shields.io/badge/PixiJS-8-E72264" alt="PixiJS">
  <img src="https://img.shields.io/badge/node:sqlite-builtin-003B57" alt="SQLite">
</p>

<p align="center"><img src="assets/demo.gif" alt="English crew demo: agent teamwork, reports, wiki, and workflows"></p>

## Features

- **One chat**: ask in plain words and attach pictures; a conductor assigns the work, and you get a report once review and tests pass
- **Copies on demand**: a member needed twice at once works through a copy that leaves when the task ends
- **Guarded tools**: dangerous commands and writes outside a member's scope are blocked, and anything unusual is asked on a card
- **Your rules**: change each member's nickname, model, tools, skills, and MCP access, and edit the workflow
- **Memory**: what the crew learns goes into a project wiki, and every step leaves a log
- **The camp**: members walk, sit by the fire, and cast spells while they work; click one to open its log
- **Model connections**: use a [Claude Code](https://docs.claude.com/en/docs/claude-code/overview) login, an encrypted Anthropic API key, or a model from OpenCode

## Install

You need Node.js 24+.

```bat
npm install
git config core.hooksPath scripts/hooks
```

The hooks bump the version on each commit.

## Run

```bat
npm start
```

crew runs on the [OpenCode](https://opencode.ai) you already use, 1.18, 1.19, or 2.2 (2.x is not on Windows), with your own config: its providers, logins, skills, MCP servers, and plugins. crew finds the program on its own, or takes the path you enter in **Connect → OpenCode**; with no OpenCode installed, it uses the OpenCode 1 it carries. There, select a tool-capable model and choose **Use this**. The list shows the provider and image support. Local models appear first. Selecting a hosted model sends its prompts and attachments to its provider. Every tool call OpenCode makes for a member, its own tools and your MCP servers alike, goes through crew's guard first. OpenCode 1 does not ask about a shell command that only changes folder (such as `cd . > file`) or about a custom tool, so crew adds a plugin that brings those to the guard too. OpenCode 2 has no such hook, so there crew offers only the tools known to ask and gives members its own shell, which brings every command to the guard; it will not run where you saved "always allow" answers for the project in OpenCode 2, since those come before the guard. crew takes only the OpenCode versions it was checked against, and if the one you installed is another, it uses the one it carries. MCP servers and skills you set up in OpenCode or OpenWork show in each member's permissions, off until you turn them on: a member calls only the servers it holds and gets only its own skills. crew's runs are removed from your OpenCode history when you delete their session. A project's own OpenCode config is not read. The first time, OpenCode may take a few minutes to get ready.

## Build

```bat
npm run package
```

The app lands at `build/crew.exe`.

## Test

```bat
npm test
```
