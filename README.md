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
- **Model connections**: use a [Claude Code](https://docs.claude.com/en/docs/claude-code/overview) login, an encrypted Anthropic API key, or a model from OpenCode 2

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

On macOS, install OpenWork in Applications. In **Connect → OpenCode**, select a tool-capable model and choose **Use this**. The list shows the provider and image support. Local models appear first while Ollama is running. Selecting a hosted model sends its prompts and attachments to its provider.

## Build

```bat
npm run package
```

The app lands at `build/crew.exe`.

## Test

```bat
npm test
```
