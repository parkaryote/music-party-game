import { useEffect, useState } from 'react';
import { io, Socket } from 'socket.io-client';

// One connection for the whole app. Creating it at module scope (instead of inside a
// component) keeps React StrictMode's double-mount in development from tearing it down.
const socket: Socket = io({ autoConnect: false });

export function useSocket(): { socket: Socket; connected: boolean; failing: boolean } {
  const [connected, setConnected] = useState(socket.connected);
  /** True once several connection attempts in a row have failed. */
  const [failing, setFailing] = useState(false);

  useEffect(() => {
    let failures = 0;
    const onConnect = () => {
      failures = 0;
      setFailing(false);
      setConnected(true);
    };
    const onDisconnect = () => setConnected(false);
    const onConnectError = () => {
      failures += 1;
      if (failures >= 3) setFailing(true);
    };
    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('connect_error', onConnectError);
    socket.connect();

    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('connect_error', onConnectError);
    };
  }, []);

  return { socket, connected, failing };
}
