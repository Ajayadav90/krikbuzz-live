import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createWsRooms } from '../../src/ws/wsRooms.js';

describe('createWsRooms', () => {
  it('registers multiple clients per match and isolates rooms across matches', () => {
    const rooms = createWsRooms();
    const c1 = { id: 'c1' };
    const c2 = { id: 'c2' };
    const c3 = { id: 'c3' };

    rooms.addClient('demo', c1);
    rooms.addClient('demo', c2);
    rooms.addClient('match-2', c3);

    assert.equal(rooms.getRoomCount(), 2);
    assert.equal(rooms.getClientCount('demo'), 2);
    assert.equal(rooms.getClientCount('match-2'), 1);
    assert.equal(rooms.getClientCount(), 3);
    assert.deepEqual(rooms.getClients('demo'), [c1, c2]);
    assert.deepEqual(rooms.getClients('match-2'), [c3]);
    assert.deepEqual(rooms.getClients('missing'), []);
  });

  it('deletes empty room Sets on last disconnect and ignores duplicate cleanup safely', () => {
    const rooms = createWsRooms();
    const c1 = { id: 'c1' };
    const c2 = { id: 'c2' };

    rooms.addClient('demo', c1);
    rooms.addClient('demo', c2);

    assert.equal(rooms.removeClient('demo', c1), true);
    assert.equal(rooms.removeClient('demo', c1), false); // duplicate cleanup
    assert.equal(rooms.getRoomCount(), 1);
    assert.equal(rooms.getClientCount('demo'), 1);

    assert.equal(rooms.removeClient('demo', c2), true);
    assert.equal(rooms.getRoomCount(), 0);
    assert.equal(rooms.getClientCount('demo'), 0);
    assert.equal(rooms.removeClient('demo', c2), false); // empty room cleanup
  });

  it('returns snapshot arrays so mutation during broadcast iteration is safe', () => {
    const rooms = createWsRooms();
    const c1 = { id: 'c1' };
    const c2 = { id: 'c2' };
    rooms.addClient('demo', c1);
    rooms.addClient('demo', c2);

    const snapshot = rooms.getClients('demo');
    rooms.removeClient('demo', c1);
    assert.equal(snapshot.length, 2);
    assert.equal(rooms.getClientCount('demo'), 1);
  });
});
