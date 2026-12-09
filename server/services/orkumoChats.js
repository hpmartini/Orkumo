/**
 * Orkumo chats (#19): chats started without a project run as agent sessions in a folder of their
 * own, `<data>/chats` (not ~: Claude Code refuses `--bg` there). That folder is what marks a
 * session as a chat.
 */
import fs from 'fs';
import path from 'path';
import { getDataPath } from './dataPath.js';

export const chatsDir = (dataDir = getDataPath()) => path.join(dataDir, 'chats');

/** The chats folder, created on first use; its real path (agents report real paths) */
export function ensureChatsDir(dir = chatsDir()) {
  fs.mkdirSync(dir, { recursive: true });
  return fs.realpathSync(dir);
}
