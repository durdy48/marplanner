/** The few Telegram Bot API calls the bot needs, over long polling. Error messages never carry
 * the URL, because it contains the bot token. */

export class TelegramError extends Error {}

export interface TelegramUser {
  id: number;
}

export interface TelegramChat {
  id: number;
  type: string;
}

export interface TelegramMessage {
  message_id: number;
  from?: TelegramUser;
  chat: TelegramChat;
  text?: string;
  voice?: { file_id: string; duration: number };
}

export interface CallbackQuery {
  id: string;
  from: TelegramUser;
  data?: string;
  message?: TelegramMessage;
}

export interface Update {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: CallbackQuery;
}

export interface InlineButton {
  text: string;
  callback_data: string;
}

/** Inline keyboard: one array per row. */
export type Keyboard = InlineButton[][];

export interface BotCommand {
  command: string;
  description: string;
}

export interface Telegram {
  getUpdates(offset: number, timeoutSeconds: number): Promise<Update[]>;
  sendMessage(chatId: number, html: string, keyboard?: Keyboard): Promise<void>;
  sendPhoto(chatId: number, png: Blob, captionHtml: string, keyboard?: Keyboard): Promise<void>;
  setCommands(commands: readonly BotCommand[]): Promise<void>;
  sendDocument(chatId: number, file: Blob, filename: string, captionHtml: string): Promise<void>;
  sendTyping(chatId: number): Promise<void>;
  answerCallback(callbackId: string, text?: string): Promise<void>;
  removeButtons(chatId: number, messageId: number): Promise<void>;
  downloadFile(fileId: string): Promise<Blob>;
}

export function createTelegram(token: string, doFetch: typeof fetch = fetch): Telegram {
  const base = `https://api.telegram.org/bot${token}`;

  async function call<T>(method: string, body: unknown, timeoutMs = 30_000): Promise<T> {
    let response: Response;
    try {
      response = await doFetch(`${base}/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new TelegramError(`${method}: ${(error as Error).name}`);
    }
    const payload = (await response.json().catch(() => null)) as {
      ok?: boolean;
      result?: T;
      description?: string;
    } | null;
    if (!response.ok || !payload?.ok) {
      throw new TelegramError(`${method}: ${response.status} ${payload?.description ?? ""}`.trim());
    }
    return payload.result as T;
  }

  async function upload(method: string, form: FormData): Promise<void> {
    let response: Response;
    try {
      response = await doFetch(`${base}/${method}`, {
        method: "POST",
        body: form,
        signal: AbortSignal.timeout(60_000),
      });
    } catch (error) {
      throw new TelegramError(`${method}: ${(error as Error).name}`);
    }
    const payload = (await response.json().catch(() => null)) as {
      ok?: boolean;
      description?: string;
    } | null;
    if (!response.ok || !payload?.ok) {
      throw new TelegramError(`${method}: ${response.status} ${payload?.description ?? ""}`.trim());
    }
  }

  return {
    getUpdates: (offset, timeoutSeconds) =>
      call<Update[]>(
        "getUpdates",
        { offset, timeout: timeoutSeconds, allowed_updates: ["message", "callback_query"] },
        (timeoutSeconds + 15) * 1000
      ),
    async sendMessage(chatId, html, keyboard) {
      await call("sendMessage", {
        chat_id: chatId,
        text: html,
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        ...(keyboard?.length ? { reply_markup: { inline_keyboard: keyboard } } : {}),
      });
    },
    async sendPhoto(chatId, png, captionHtml, keyboard) {
      const form = new FormData();
      form.append("chat_id", String(chatId));
      form.append("photo", png, "briefing.png");
      form.append("caption", captionHtml);
      form.append("parse_mode", "HTML");
      if (keyboard?.length) {
        form.append("reply_markup", JSON.stringify({ inline_keyboard: keyboard }));
      }
      await upload("sendPhoto", form);
    },
    async sendDocument(chatId, file, filename, captionHtml) {
      const form = new FormData();
      form.append("chat_id", String(chatId));
      form.append("document", file, filename);
      form.append("caption", captionHtml);
      form.append("parse_mode", "HTML");
      await upload("sendDocument", form);
    },
    async setCommands(commands) {
      await call("setMyCommands", { commands });
    },
    async sendTyping(chatId) {
      await call("sendChatAction", { chat_id: chatId, action: "typing" });
    },
    async answerCallback(callbackId, text) {
      await call("answerCallbackQuery", {
        callback_query_id: callbackId,
        ...(text ? { text } : {}),
      });
    },
    async removeButtons(chatId, messageId) {
      await call("editMessageReplyMarkup", {
        chat_id: chatId,
        message_id: messageId,
        reply_markup: { inline_keyboard: [] },
      });
    },
    async downloadFile(fileId) {
      const file = await call<{ file_path?: string }>("getFile", { file_id: fileId });
      if (!file.file_path) throw new TelegramError("getFile: no file path");
      let response: Response;
      try {
        response = await doFetch(`https://api.telegram.org/file/bot${token}/${file.file_path}`, {
          signal: AbortSignal.timeout(30_000),
        });
      } catch (error) {
        throw new TelegramError(`download: ${(error as Error).name}`);
      }
      if (!response.ok) throw new TelegramError(`download: ${response.status}`);
      return response.blob();
    },
  };
}
