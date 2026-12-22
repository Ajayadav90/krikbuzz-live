/**
 * Match-scoped subscriber registry backed by Map<matchId, Set<client>>.
 * Automatically deletes empty room Sets when the last client disconnects.
 */
export function createWsRooms() {
  const rooms = new Map();

  function addClient(matchId, client) {
    let room = rooms.get(matchId);
    if (!room) {
      room = new Set();
      rooms.set(matchId, room);
    }
    room.add(client);
    return client;
  }

  function removeClient(matchId, client) {
    const room = rooms.get(matchId);
    if (!room) {
      return false;
    }
    const deleted = room.delete(client);
    if (room.size === 0) {
      rooms.delete(matchId);
    }
    return deleted;
  }

  function getClients(matchId) {
    const room = rooms.get(matchId);
    return room ? [...room] : [];
  }

  function getAllClients() {
    const all = [];
    for (const room of rooms.values()) {
      for (const client of room) {
        all.push(client);
      }
    }
    return all;
  }

  function getRoomCount() {
    return rooms.size;
  }

  function getClientCount(matchId) {
    if (matchId !== undefined) {
      return rooms.get(matchId)?.size ?? 0;
    }
    let total = 0;
    for (const room of rooms.values()) {
      total += room.size;
    }
    return total;
  }

  function clear() {
    rooms.clear();
  }

  return {
    addClient,
    removeClient,
    getClients,
    getAllClients,
    getRoomCount,
    getClientCount,
    clear,
  };
}
