import { useEffect, useState } from 'react';
import type { ChatMessage } from '../../shared/types/core';

/**
 * The given messages in full while `wanted`: the ones the state only lists (`heldBack`) are read from the main process
 * and let go again afterwards. `full` returns a message as listed until its full version has arrived.
 */
export function useFullMessages(messages: ChatMessage[], wanted: boolean) {
  const [read, setRead] = useState<ReadonlyMap<string, ChatMessage>>();
  const missing = wanted ? messages.filter((message) => message.heldBack && !read?.has(message.id)) : [],
    key = missing.map((message) => message.id).join('|');
  useEffect(() => {
    if (!key) return;
    let active = true;
    window.aelion
      .readMessages(key.split('|'))
      .then((found) => {
        if (active) setRead((before) => new Map([...(before || []), ...found.map((item) => [item.id, item] as const)]));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [key]);
  useEffect(() => {
    if (!wanted) setRead(undefined);
  }, [wanted]);
  return (message: ChatMessage) => (message.heldBack && read?.get(message.id)) || message;
}
