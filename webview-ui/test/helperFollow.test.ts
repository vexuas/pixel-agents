/**
 * Helpers (sub-agents) stay with their lead.
 *
 * A helper borrows a free computer in its lead's room, and stands by its lead
 * when there is none. It used to wander like an idle agent, then sit down to
 * work wherever the wander had left it — rooms away from its lead. Now it never
 * wanders: it keeps within HELPER_FOLLOW_RADIUS_TILES of its lead, in the same
 * room and clear of other labels, walks back when the lead moves, and sits
 * where it stands while working.
 *
 * Run with: npm test
 */

import assert from 'node:assert/strict';

import { test } from 'vitest';

import {
  HELPER_FOLLOW_RADIUS_TILES,
  HELPER_STAND_UP_DELAY_SEC,
  LABEL_CLEARANCE_COLS,
  LABEL_CLEARANCE_ROWS,
} from '../src/constants.js';
import { OfficeState } from '../src/office/engine/officeState.js';
import type { Character, OfficeLayout } from '../src/office/types.js';
import { CharacterState, Direction, TILE_SIZE, TileType } from '../src/office/types.js';

function floorLayout(cols = 20, rows = 12): OfficeLayout {
  return {
    version: 1,
    cols,
    rows,
    tiles: new Array<TileType>(cols * rows).fill(TileType.FLOOR_1),
    furniture: [],
  };
}

/** Run the office for `seconds` in 1/30 s frames. */
function run(os: OfficeState, seconds: number): void {
  for (let t = 0; t < seconds; t += 1 / 30) os.update(1 / 30);
}

function distance(a: Character, b: Character): number {
  return Math.max(Math.abs(a.tileCol - b.tileCol), Math.abs(a.tileRow - b.tileRow));
}

function teleport(ch: Character, col: number, row: number): void {
  ch.tileCol = col;
  ch.tileRow = row;
  ch.x = col * TILE_SIZE + TILE_SIZE / 2;
  ch.y = row * TILE_SIZE + TILE_SIZE / 2;
  ch.path = [];
}

function officeWithHelper(): { os: OfficeState; lead: Character; helper: Character } {
  const os = new OfficeState(floorLayout());
  os.addAgent(1, undefined, undefined, undefined, true);
  const lead = os.characters.get(1)!;
  teleport(lead, 3, 3);
  const helper = os.characters.get(os.addSubagent(1, 'tool-1'))!;
  return { os, lead, helper };
}

test('an idle helper never wanders away from its lead', () => {
  const { os, lead, helper } = officeWithHelper();
  helper.isActive = false;

  for (let i = 0; i < 12; i++) {
    run(os, 5);
    assert.ok(distance(helper, lead) <= HELPER_FOLLOW_RADIUS_TILES, `drifted at ${i * 5}s`);
  }
});

test('a helper follows its lead to the other side of the office', () => {
  const { os, lead, helper } = officeWithHelper();
  run(os, 1);

  teleport(lead, 16, 9);
  run(os, 10);

  assert.ok(distance(helper, lead) <= HELPER_FOLLOW_RADIUS_TILES);
  assert.ok(distance(helper, lead) > 0, 'never on the lead itself');
});

test('a working helper sits beside its lead, facing it', () => {
  const { os, lead, helper } = officeWithHelper();
  helper.isActive = true;
  teleport(lead, 10, 6);
  run(os, 10);

  assert.equal(helper.state, CharacterState.TYPE);
  assert.ok(distance(helper, lead) <= HELPER_FOLLOW_RADIUS_TILES);
  const dc = lead.tileCol - helper.tileCol;
  const dr = lead.tileRow - helper.tileRow;
  const facing =
    Math.abs(dc) >= Math.abs(dr) ? (dc > 0 ? 'right' : 'left') : dr > 0 ? 'down' : 'up';
  const dirName = ['down', 'left', 'right', 'up'][helper.dir];
  assert.equal(dirName, facing);
});

test('two helpers of one lead settle on different tiles', () => {
  const { os, lead, helper } = officeWithHelper();
  const second = os.characters.get(os.addSubagent(1, 'tool-2'))!;
  teleport(lead, 12, 6);
  run(os, 10);

  assert.notDeepEqual([helper.tileCol, helper.tileRow], [second.tileCol, second.tileRow]);
  assert.ok(distance(second, lead) <= HELPER_FOLLOW_RADIUS_TILES);
});

test("helpers stay around their lead's seat while the lead wanders off", () => {
  const { os, lead, helper } = officeWithHelper();
  os.seats.set('chair', {
    uid: 'chair',
    seatCol: 5,
    seatRow: 5,
    facingDir: Direction.DOWN,
    assigned: true,
  });
  lead.seatId = 'chair';
  lead.isActive = false;
  const seat = { tileCol: 5, tileRow: 5 } as Character;

  teleport(lead, 16, 9);
  lead.state = CharacterState.IDLE;
  lead.wanderTimer = Infinity; // the lead stays where it wandered to
  run(os, 10);

  assert.ok(distance(helper, seat) <= HELPER_FOLLOW_RADIUS_TILES, 'stays at the seat');
  assert.ok(distance(helper, lead) > HELPER_FOLLOW_RADIUS_TILES, 'did not trail the lead');
});

test('a helper stays seated through the short gap between two tool calls', () => {
  const { os, helper } = officeWithHelper();
  helper.isActive = true;
  run(os, 3);
  assert.equal(helper.state, CharacterState.TYPE);
  const dir = helper.dir;

  // One tool call ends and the next starts a moment later: it keeps working.
  os.setAgentActive(helper.id, false);
  run(os, HELPER_STAND_UP_DELAY_SEC / 2);
  assert.equal(helper.state, CharacterState.TYPE, 'did not stand up between tool calls');
  os.setAgentActive(helper.id, true);
  run(os, 1);
  assert.equal(helper.state, CharacterState.TYPE);
  assert.equal(helper.dir, dir);
});

test('a helper stands once it has been waiting a while', () => {
  const { os, helper } = officeWithHelper();
  helper.isActive = true;
  run(os, 3);
  os.setAgentActive(helper.id, false);
  run(os, HELPER_STAND_UP_DELAY_SEC + 0.5);
  assert.equal(helper.state, CharacterState.IDLE);
});

function officeWithHelpers(
  layout: OfficeLayout,
  lead: { col: number; row: number },
  count: number,
): { os: OfficeState; tiles: Array<{ col: number; row: number }> } {
  const os = new OfficeState(layout);
  os.addAgent(1, undefined, undefined, undefined, true);
  teleport(os.characters.get(1)!, lead.col, lead.row);
  const helpers = Array.from({ length: count }, (_, i) =>
    os.characters.get(os.addSubagent(1, `tool-${i}`))!,
  );
  run(os, 5);
  return { os, tiles: helpers.map((h) => ({ col: h.tileCol, row: h.tileRow })) };
}

test('helpers stand where no label covers another', () => {
  const lead = { col: 10, row: 5 };
  const { tiles } = officeWithHelpers(floorLayout(), lead, 4);

  const all = [lead, ...tiles];
  all.forEach((a, i) => {
    for (const b of all.slice(i + 1)) {
      const isClear =
        Math.abs(a.col - b.col) >= LABEL_CLEARANCE_COLS ||
        Math.abs(a.row - b.row) >= LABEL_CLEARANCE_ROWS;
      assert.ok(isClear, `${JSON.stringify(a)} and ${JSON.stringify(b)}`);
    }
  });
});

test('a crowd of helpers still gets a tile each near the lead', () => {
  const lead = { col: 10, row: 5 };
  const { tiles } = officeWithHelpers(floorLayout(), lead, 20);

  assert.equal(new Set(tiles.map((t) => `${t.col},${t.row}`)).size, 20);
  for (const t of tiles) {
    const away = Math.max(Math.abs(t.col - lead.col), Math.abs(t.row - lead.row));
    assert.ok(away > 0 && away <= HELPER_FOLLOW_RADIUS_TILES);
  }
});

test('helpers never stand through the door in the next room', () => {
  const layout = floorLayout();
  const wallCol = 8;
  for (let row = 0; row < layout.rows; row++) {
    if (row !== 3) layout.tiles[row * layout.cols + wallCol] = TileType.WALL;
  }
  const { tiles } = officeWithHelpers(layout, { col: 6, row: 5 }, 4);

  for (const t of tiles) assert.ok(t.col < wallCol, `stood at ${t.col},${t.row}`);
});

function addDesk(os: OfficeState, uid: string, col: number, row: number): void {
  os.seats.set(uid, {
    uid,
    seatCol: col,
    seatRow: row,
    facingDir: Direction.RIGHT,
    assigned: false,
  });
  os.seatWorkstations.set(uid, `pc-${uid}`);
  os.blockedTiles.add(`${col},${row}`);
}

function officeWithLeadAt(layout: OfficeLayout, col: number, row: number): OfficeState {
  const os = new OfficeState(layout);
  os.addAgent(1, undefined, undefined, undefined, true);
  teleport(os.characters.get(1)!, col, row);
  return os;
}

test('a helper works at the closest free computer', () => {
  const os = officeWithLeadAt(floorLayout(), 3, 5);
  addDesk(os, 'far', 3, 10);
  addDesk(os, 'near', 3, 8);
  const helper = os.characters.get(os.addSubagent(1, 'tool-1'))!;
  helper.isActive = true;
  run(os, 5);

  assert.equal(helper.seatId, 'near');
  assert.deepEqual([helper.tileCol, helper.tileRow, helper.dir], [3, 8, Direction.RIGHT]);
  assert.equal(helper.state, CharacterState.TYPE);
});

test('a helper passes over a closer computer where its label would cover another', () => {
  const os = officeWithLeadAt(floorLayout(), 3, 5);
  addDesk(os, 'covering', 5, 5);
  addDesk(os, 'clear', 8, 5);

  assert.equal(os.characters.get(os.addSubagent(1, 'tool-1'))!.seatId, 'clear');
});

test('a helper stands by its lead once every computer is taken', () => {
  const os = officeWithLeadAt(floorLayout(), 3, 5);
  addDesk(os, 'only', 5, 5);
  os.addSubagent(1, 'tool-1');
  const second = os.characters.get(os.addSubagent(1, 'tool-2'))!;
  run(os, 5);

  assert.equal(second.seatId, null);
  assert.ok(distance(second, os.characters.get(1)!) <= HELPER_FOLLOW_RADIUS_TILES);
});

test('a finished helper leaves its computer free for the next one', () => {
  const os = officeWithLeadAt(floorLayout(), 3, 5);
  addDesk(os, 'only', 5, 5);
  os.addSubagent(1, 'tool-1');
  os.removeSubagent(1, 'tool-1');

  assert.equal(os.characters.get(os.addSubagent(1, 'tool-2'))!.seatId, 'only');
});

test('a helper leaves a computer in the next room alone', () => {
  const layout = floorLayout();
  for (let row = 0; row < layout.rows; row++) layout.tiles[row * layout.cols + 5] = TileType.WALL;
  const os = officeWithLeadAt(layout, 3, 5);
  addDesk(os, 'next-room', 7, 5);

  assert.equal(os.characters.get(os.addSubagent(1, 'tool-1'))!.seatId, null);
});

test('a helper gives up its computer when its lead moves away', () => {
  const os = officeWithLeadAt(floorLayout(), 3, 5);
  addDesk(os, 'only', 5, 5);
  const helper = os.characters.get(os.addSubagent(1, 'tool-1'))!;
  run(os, 2);
  const lead = os.characters.get(1)!;
  lead.isActive = true;
  teleport(lead, 17, 5);
  run(os, 10);

  assert.equal(os.seats.get('only')!.assigned, false);
  assert.ok(distance(helper, lead) <= HELPER_FOLLOW_RADIUS_TILES);
});

test('a helper is back at its own computer after a reconnect', () => {
  const os = officeWithLeadAt(floorLayout(), 3, 5);
  addDesk(os, 'near', 3, 8);
  addDesk(os, 'far', 3, 11);
  os.addSubagent(1, 'tool-1');
  os.addSubagent(1, 'tool-2');
  os.detachSubagentsForResync();

  assert.equal(os.characters.get(os.addSubagent(1, 'tool-2'))!.seatId, 'far');
  assert.equal(os.characters.get(os.addSubagent(1, 'tool-1'))!.seatId, 'near');
});

test('a helper gives its computer to a new session with nowhere to sit', () => {
  const os = officeWithLeadAt(floorLayout(), 3, 5);
  addDesk(os, 'only', 5, 5);
  const helper = os.characters.get(os.addSubagent(1, 'tool-1'))!;
  helper.isActive = true;
  os.addAgent(2, undefined, undefined, undefined, true);
  run(os, 5);

  assert.equal(os.characters.get(2)!.seatId, 'only');
  assert.equal(helper.seatId, null);
  assert.ok(distance(helper, os.characters.get(2)!) > 0);
});

test('a computer a finished helper left goes to one new session only', () => {
  const os = officeWithLeadAt(floorLayout(), 3, 5);
  addDesk(os, 'only', 5, 5);
  os.addSubagent(1, 'tool-1');
  os.removeSubagent(1, 'tool-1');
  os.addAgent(2, undefined, undefined, undefined, true);
  os.addAgent(3, undefined, undefined, undefined, true);

  assert.equal(os.characters.get(2)!.seatId, 'only');
  assert.equal(os.characters.get(3)!.seatId, null);
});

test('a helper moves off its computer when a session took it during a reconnect', () => {
  const os = officeWithLeadAt(floorLayout(), 3, 5);
  addDesk(os, 'only', 5, 5);
  os.addSubagent(1, 'tool-1');
  os.detachSubagentsForResync();
  os.addAgent(2, undefined, undefined, undefined, true);
  const helper = os.characters.get(os.addSubagent(1, 'tool-1'))!;
  helper.isActive = true;
  run(os, 5);

  assert.equal(os.characters.get(2)!.seatId, 'only');
  assert.ok(distance(helper, os.characters.get(2)!) > 0);
});

test('a teammate sits in its own room before a closer seat behind a wall', () => {
  const layout = floorLayout();
  for (let row = 0; row < layout.rows; row++) layout.tiles[row * layout.cols + 5] = TileType.WALL;
  const os = officeWithLeadAt(layout, 4, 5);
  addDesk(os, 'next-room', 6, 5);
  addDesk(os, 'own-room', 1, 5);
  os.addAgent(2, undefined, undefined, undefined, true, undefined, 1);

  assert.equal(os.characters.get(2)!.seatId, 'own-room');
});
