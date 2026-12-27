import { json, withUser } from "@/lib/api";
import { ollamaStatus } from "@/lib/ai/ollama";

export const GET = withUser(async () => json(await ollamaStatus()), { limit: 30 });
