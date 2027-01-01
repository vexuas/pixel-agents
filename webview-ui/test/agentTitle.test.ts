/** The session title on a character: what the office calls the agent, on the
 *  label over it and on a piece it is working at. */

import assert from 'node:assert/strict';

import { test } from 'vitest';

import { agentLabelFactsOf } from '../src/office/agentLabelFacts.js';
import { agentLabelName } from '../src/office/agentLabelView.js';
import { OfficeState } from '../src/office/engine/officeState.js';

function nameOverCharacter(os: OfficeState, id: number): string | null {
  return agentLabelName(
    agentLabelFactsOf(os.characters.get(id)!, {
      id,
      selected: false,
      agentTools: {},
      subagentTools: {},
      subagentCharacters: [],
      characterNameOf: () => 'Byte',
    }),
  );
}

test('a titled agent is named by its session title', () => {
  const os = new OfficeState();
  os.addAgent(1);

  os.setAgentTitle(1, 'Refactor the parser');

  assert.equal(nameOverCharacter(os, 1), 'Refactor the parser');
  assert.equal(os.pieces.nameOf(1), 'Refactor the parser');
});

test('an agent whose title is cleared goes back to its character’s name', () => {
  const os = new OfficeState();
  os.addAgent(1);
  os.setAgentTitle(1, 'Refactor the parser');

  os.setAgentTitle(1, undefined);

  assert.equal(nameOverCharacter(os, 1), 'Byte');
});
