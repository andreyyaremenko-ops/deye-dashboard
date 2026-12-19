/** LiveKit: токени для телефона й телевізора та прибирання кімнат. Ключі лишаються на сервері. */
import { AccessToken, RoomAgentDispatch, RoomServiceClient, TrackSource } from "livekit-server-sdk";
import { randomToken } from "../lib/crypto.ts";
import { ASSISTANT_AGENT, ASSISTANT_GUEST } from "@deye/shared/assistant";

export interface LivekitOps {
  publicUrl: string;
  /**
   * Створює кімнату й кличе в неї агента. Робить це сервер, а не токен гостя: ТБ зазвичай заходить раніше за
   * телефон, і тоді кімната створилась би без агента. У metadata лише id розмови — її видно учасникам.
   */
  openRoom(room: string): Promise<void>;
  guestToken(room: string, ttlS: number): Promise<string>;
  tvToken(room: string, ttlS: number): Promise<string>;
  closeRoom(room: string): Promise<void>;
}

export function livekitOps(o: { key: string; secret: string; internalUrl: string; publicUrl: string }): LivekitOps {
  const rooms = new RoomServiceClient(o.internalUrl, o.key, o.secret);
  return {
    publicUrl: o.publicUrl,
    async openRoom(room) {
      await rooms.createRoom({ name: room, emptyTimeout: 30, departureTimeout: 5, maxParticipants: 12,
        agents: [new RoomAgentDispatch({ agentName: ASSISTANT_AGENT, metadata: JSON.stringify({ sid: room }) })] });
    },
    async guestToken(room, ttlS) {
      const t = new AccessToken(o.key, o.secret, { identity: ASSISTANT_GUEST, ttl: ttlS });
      t.addGrant({ roomJoin: true, room, canSubscribe: true, canPublish: true, canPublishSources: [TrackSource.MICROPHONE], canPublishData: true });
      return t.toJwt();
    },
    async tvToken(room, ttlS) {
      const t = new AccessToken(o.key, o.secret, { identity: `tv-${randomToken(6)}`, ttl: ttlS });
      t.addGrant({ roomJoin: true, room, canSubscribe: true, canPublish: false, canPublishData: false, canUpdateOwnMetadata: true });
      return t.toJwt();
    },
    async closeRoom(room) { await rooms.deleteRoom(room).catch(() => {}); },   // кімнати вже може не бути
  };
}
