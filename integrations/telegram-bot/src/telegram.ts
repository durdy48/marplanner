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

export interface Telegram {
  getUpdates(offset: number, timeoutSeconds: number): Promise<Update[]>;
  sendMessage(chatId: number, html: string, buttons?: InlineButton[]): Promise<void>;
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

  return {
    getUpdates: (offset, timeoutSeconds) =>
      call<Update[]>(
        "getUpdates",
        { offset, timeout: timeoutSeconds, allowed_updates: ["message", "callback_query"] },
        (timeoutSeconds + 15) * 1000
      ),
    async sendMessage(chatId, html, buttons) {
      await call("sendMessage", {
        chat_id: chatId,
        text: html,
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        ...(buttons?.length ? { reply_markup: { inline_keyboard: [buttons] } } : {}),
      });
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
