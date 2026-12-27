import { ollamaChat, type ChatFn } from "@/lib/ai/ollama";

/** The app's single entry point to a language model. Tests mock this module. */
export function getChat(): ChatFn {
  return (messages, format) => ollamaChat(messages, format);
}
