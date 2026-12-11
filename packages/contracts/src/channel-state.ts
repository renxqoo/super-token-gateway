import { z } from "zod";

export const channelStateSchema = z.enum(["DRAFT", "ACTIVE", "PAUSED"]);

export type ChannelState = z.infer<typeof channelStateSchema>;
