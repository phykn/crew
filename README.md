<h1 align="center">crew</h1>

<p align="center"><b>An AI dev team you can watch work.</b><br>
Ask for a change in one line. A lead hands it to the agents it needs, and they build it, check it, and send it back until it holds, in a pixel-art camp on your desktop.</p>

<p align="center">
  <a href="https://cdn.jsdelivr.net/gh/phykn/crew@main/assets/crew.mp4"><img src="assets/demo.webp" width="960" alt="A task typed in one line goes through plan, build, review, and tests in a pixel camp, and comes back as a report with its diff"></a><br>
  <a href="https://cdn.jsdelivr.net/gh/phykn/crew@main/assets/crew.mp4">Watch the full film, with sound (29 s)</a>
</p>

<p align="center">
  <a href="#get-started">Get started</a> ·
  <a href="#what-it-does">What it does</a> ·
  <a href="#bring-your-own-model">Models</a> ·
  <a href="docs/agents.md">Meet the crew</a>
</p>

## Why crew

One agent that writes code also grades its own homework. In crew, the one who writes the change never signs it off: someone else checks it, and sends it back with notes until it holds. The app sees to that, whatever the agents decide. You talk to one lead, and read one report at the end.

And you can see it happen. Every task has its place in one list, and in **Crew** whoever is working is casting a spell by the fire.

## What it does

- **Takes the steps the work needs.** A typo is one edit and one test. A large change gets research, a plan, and reviews. The lead decides each time, and can add steps on the way.
- **Never leaves a change unchecked.** The app looks at the files that really changed: a small change is tested, a larger one is reviewed too, and failed work goes back with concrete points.
- **Asks before anything unusual.** Commands such as `git push` and `rm -r`, and writes outside a member's scope, are blocked. A tool outside a member's role comes to you as a card.
- **Shows every line, and takes it back.** Open the diff of each file, drag across lines to leave notes, or undo the whole task. In a git project your branch, index, and HEAD stay untouched.
- **Remembers your project.** What the crew learns goes into a wiki in the project's `.crew` folder, as plain Markdown.
- **Works the way you say.** The lead makes a workflow for each task; save one that worked, change it, and ask the lead to run it again, and change each member's name, model, tools, skills, and MCP servers.
- **Handles more than one thing.** Steps that can run side by side do, and a member needed twice sends a copy.
- **Gives each task its own window.** The list on the left says what waits on you, what is at work, and what is done. Open a task to see what each member handed in, ask it something, or change your mind, without going through the lead.
- **Mixes models.** Each member can run on a model of its own, so a change can be checked by a different model than the one that wrote it.

## Get started

You need [Node.js](https://nodejs.org) 24 or later, on macOS or Windows.

```sh
git clone https://github.com/phykn/crew
cd crew
npm install
npm start
```

Then pick a model under **Connect**, open a project folder, and ask for something. The window speaks English and Korean; the switch is at its top right.

Handy keys, with Ctrl in place of Cmd on Windows: **Cmd+1** to **Cmd+6** for the screens, **Cmd+N** for a new chat, **Cmd+K** to pick a chat, **Cmd+L** for the message box, and **Cmd+F** to search the conversation. On a Mac, closing the window while the crew works only hides it.

To make an app you can keep, run `npm run package`. It lands in `build/`: `crew.exe` on Windows, `crew.app` in its own folder on macOS.

### Opening a downloaded build on macOS

The app is not notarized by Apple, so macOS stops a downloaded copy the first time. Open it once, close the warning, then go to **System Settings → Privacy & Security** and choose **Open Anyway** beside crew. After that it opens as usual. An app you built yourself opens without this.

## Bring your own model

| Connection     | What you need                                                                                                                                             |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **OpenCode**   | Nothing to install: crew uses the [OpenCode](https://opencode.ai) you have, or the one it carries. Hosted and local models that can call tools both work. |
| **Claude API** | An [Anthropic API key](https://platform.claude.com/), kept encrypted on your computer. Billed by use.                                                     |

crew also runs on a [Claude Code](https://code.claude.com/docs/en/overview) login already on your computer, within your own plan's limits. For apps built on its Agent SDK, Anthropic [points to API keys](https://code.claude.com/docs/en/agent-sdk/overview), so a key is the safer choice.

Prompts and attachments go to the provider of the model you pick. How crew runs OpenCode, and what its guard checks there, is in [docs/opencode.md](docs/opencode.md).

## Develop

```sh
git config core.hooksPath scripts/hooks   # bumps the version on each commit
npm test                                  # unit tests
npm run test:e2e                          # packages the app and tests its window
npm run demo                              # films the app and renders the video above; needs ffmpeg and img2webp
```

[CLAUDE.md](CLAUDE.md) is the map of the code, and [docs/agents.md](docs/agents.md) explains how the crew is designed. The video is made with [HyperFrames](https://www.npmjs.com/package/hyperframes) from footage of the real app, answered by a script instead of a model.

## License

[MIT](LICENSE). The pixel font is [Galmuri](https://github.com/quiple/galmuri), under the SIL Open Font License. The Claude Agent SDK that crew depends on has [its own terms](https://code.claude.com/docs/en/legal-and-compliance).
