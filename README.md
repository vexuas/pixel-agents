# Pixel Agents, for cmux

I run a few Claude Code sessions at once in [cmux](https://github.com/manaflow-ai/cmux), and I wanted to see them all working in a little pixel office. [Pixel Agents](https://github.com/pixel-agents-hq/pixel-agents) already does that, but I couldn't tell which character was which session. They have their own names (Byte, Nova, Pip...), and those don't match anything in cmux.

So this is a fork with a few changes to make the two line up. For everything else, like features, the layout editor and troubleshooting, the [original README](https://github.com/pixel-agents-hq/pixel-agents#readme) is the place to go.

![A pixel office with five rooms and a lounge, and subagents working at computers near their session](docs/office.png)

That's with pretend sessions and the room layout from my ai-toolkit (link further down).

## What we changed

- **Names:** each character is named after its session's title, the same one cmux shows. Rename the session and the character follows.
- **Subagents:** they keep their task name over their head, so we don't have to hover to see who is doing what.
- **Desks:** subagents sit at a free computer in the same room as their session, and pick one where their name doesn't cover somebody else's. If there's no computer left, they stand nearby, and they give theirs up if a new session has nowhere to sit.
- **Teammates:** they look for a seat in their lead's room first, before one behind a wall.
- **Status:** with the new `--cmux` flag, waiting and finished follow what cmux says. Without it, a character could keep its "..." bubble after I'd already answered.
- **Questions:** a session that's waiting on an answer stays waiting, instead of flipping back to working.

## Set it up

We need Node 22 or later. Don't use `npx pixel-agents` or the VS Code extension here, those give us the original.

```bash
git clone https://github.com/vexuas/pixel-agents.git ~/Projects/pixel-agents
cd ~/Projects/pixel-agents
npm install
npm run build
```

Then start it from a terminal inside cmux:

```bash
node dist/cli.js --port 4777 --no-terminal --cmux
```

It prints a link to open in a cmux browser tab. **That link has an access token in it**, so don't share it or commit it.

The first time, the office asks to add its hooks to `~/.claude/settings.json`. Back that file up, then say yes. After that, two settings to change:

- Settings → General → Watch All Sessions, so sessions from every folder show up.
- Settings → Agents → Labels → turn on all four under "Show agent labels when:". Names only show on hover until we do.

The rest of my setup is in [ai-toolkit](https://github.com/vexuas/ai-toolkit/tree/main/laptop-setup/pixel-agents): a start script, how to dock the office in cmux, and a layout where each session gets its own room.

## Update it

We kept our changes small so pulling in the original's updates stays easy. Once per clone:

```bash
git remote add upstream https://github.com/pixel-agents-hq/pixel-agents.git
git remote set-url --push upstream no-pushing-to-upstream
```

Then whenever there's something new:

```bash
git pull
git fetch upstream
git merge upstream/main
npm install
npm run build
npm test
git push
```

If this README conflicts, keep ours with `git checkout --ours README.md`, then `git add README.md`.

Do that on one laptop only. The others get it, and any changes of our own, with:

```bash
git pull
npm install
npm run build
```

Either way, stop the office and start it again after. Starting a second one just reuses the one that's running.

## What's next

- **Our own look:** the furniture is still the original art. I want to try a few styles for the desks, chairs and computers.
- **Better session names:** the office can only be as readable as the titles Claude comes up with, so I want sessions named after their ticket. That'll live in ai-toolkit, not here.

Things that don't work yet:

- Codex sessions don't show up, the office only knows Claude Code.
- The cmux status doesn't cover teammates running inside their lead's session. The office's own hooks still handle those.
- With a lot of subagents in one room, names can still overlap.

These changes are for my own setup, so they stay in this fork. If something is broken in the original too, it's better to report it [over there](https://github.com/pixel-agents-hq/pixel-agents/issues).

## Credit

Pixel Agents is made by [Pablo De Lucca](https://github.com/pablodelucca) and its contributors, and it's under the [MIT license](LICENSE).
