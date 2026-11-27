/** Reply texts in the household language (FR-013). Replies use Telegram HTML, so every value
 * that comes from people or the API goes through `escape`. */

import type { Change, Problem } from "./actions.ts";
import { capitalize, type Language, longDate } from "./dates.ts";
import type { ItemOutcome, Saved, UndoItem } from "./executor.ts";
import type { Member, Slot } from "./marplanner.ts";

export function escape(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const SLOT_NAMES: Record<Language, Record<Slot, string>> = {
  es: { breakfast: "Desayuno", lunch: "Comida", snack: "Merienda", dinner: "Cena" },
  en: { breakfast: "Breakfast", lunch: "Lunch", snack: "Snack", dinner: "Dinner" },
};

export function slotName(slot: Slot, language: Language): string {
  return SLOT_NAMES[language][slot];
}

const TEXT = {
  es: {
    briefingsTitle: (date: string) => `Resúmenes del ${date}`,
    noBriefingMembers: "Nadie tiene el resumen diario activado en Marplanner.",
    view: "Ver",
    regenerate: "🔄 Regenerar",
    print: "🖨️ Imprimir",
    printAll: "🖨️ Imprimir todos",
    regenerateAll: "🔄 Regenerar todos",
    generate: "Generar",
    toTomorrow: "Mañana →",
    toToday: "← Hoy",
    briefingsButton: "📄 Resúmenes",
    rendering: (name: string) =>
      `El resumen de ${name} todavía se está dibujando. Prueba en unos segundos.`,
    missingBriefing: (name: string) => `${name} aún no tiene resumen para ese día.`,
    noRaster: (name: string) =>
      `El resumen de ${name} no tiene imagen: se borra a los 14 días o no se pudo dibujar. Regenéralo para tener una nueva.`,
    paused: (name: string) => `${name} tiene el resumen en pausa ese día.`,
    regeneratedAll: "Resúmenes regenerados.",
    busy: "Ya se están generando los resúmenes. Prueba en un momento.",
    pdf: "📄 PDF",
    queued: (names: string) => `Enviado a la impresora: ${names}. Te aviso cuando salga.`,
    printed: (names: string) => `🖨️ Impreso: ${names}.`,
    printFailed: (name: string, reason: string) =>
      `No se pudo imprimir ${name}${reason ? ` (${reason})` : ""}.`,
    printWaiting: (names: string) =>
      `${names} sigue en la impresora después de 3 minutos. Mira si está encendida y tiene papel.`,
    printerStopped: "La impresora se ha parado: ¿le falta papel o hay un atasco?",
    printerUnreachable: "No encuentro la impresora. ¿Está encendida y conectada a la wifi?",
    lowInk: "La impresora avisa de que queda poca tinta.",
    noPrinter:
      "No hay impresora configurada, así que te mando el PDF para imprimirlo desde el móvil.",
    pdfCaption: (name: string, date: string) =>
      `${name} · ${date}. Ábrelo y pulsa Compartir → Imprimir.`,
    goodMorning: "Buenos días. Esto es lo de hoy:",
    commands: {
      resumenes: "Ver, regenerar o imprimir los resúmenes",
      hoy: "Qué hay hoy",
      start: "Qué puedo hacer",
    },
    help: "Escríbeme o mándame una nota de voz con un cambio para un día:\n• «mañana cena pizza»\n• «Ana tiene dentista el jueves a las 17:00»\n• «nota para Leo: lleva el chándal»\n\nTambién: «¿qué hay mañana?» y «deshaz lo último».\n\n/resumenes para ver, regenerar o imprimir los resúmenes, y /hoy para lo de hoy.",
    saved: "Guardado:",
    undo: "Deshacer",
    undone: "Deshecho.",
    nothingToUndo: "No hay nada que deshacer.",
    alreadyUndone: "Eso ya se deshizo.",
    notLatest: "Solo se puede deshacer el último cambio.",
    allDay: "todo el día",
    instead: (labels: string) => `en lugar de ${labels}`,
    also: "además de lo planificado",
    replacesNote: "sustituye a la nota anterior",
    noteFor: (name: string) => `Nota para ${name}`,
    changedSince: (what: string) => `${what}: lo han cambiado desde entonces; no lo toco.`,
    goneSince: (what: string) => `${what}: ya no estaba.`,
    meal: (slot: string, date: string) => `${slot} del ${date}`,
    event: "Cita",
    note: (name: string, date: string) => `Nota para ${name} del ${date}`,
    dayEmpty: "No hay nada apuntado.",
    events: "Agenda",
    menu: "Menú",
    notes: "Notas",
    skipped: "quitado este día",
    voiceTooLong: "La nota de voz es demasiado larga; mándame una de menos de dos minutos.",
    unsupported: "Solo entiendo mensajes de texto y notas de voz.",
    failedMarplanner: "No puedo hablar con Marplanner ahora mismo. No se ha guardado nada.",
    failedModel:
      "El servicio que interpreta los mensajes no responde ahora mismo. No se ha guardado nada.",
    rateLimited:
      "He llegado al límite de uso del servicio que interpreta los mensajes. Prueba en un rato.",
    failedVoice: "No he podido transcribir la nota de voz.",
    failedTelegram: "No he podido descargar la nota de voz de Telegram.",
    problem: {
      unknownMember: (name: string) => `No sé quién es «${name}». ¿Para quién es?`,
      ambiguousMember: (name: string, candidates: string) =>
        `«${name}» puede ser ${candidates}. ¿Cuál?`,
      badDate: "No he entendido la fecha. ¿Qué día?",
      pastDate: (date: string) => `El ${date} ya ha pasado. ¿Qué día querías?`,
      badSlot: "¿En qué comida: desayuno, comida, merienda o cena?",
      badTime: "No he entendido la hora. ¿A qué hora?",
      emptyText: "Me falta el texto. ¿Qué pongo?",
      mealsInactive: "El menú está desactivado en Marplanner, así que no puedo apuntar comidas.",
      notesInactive: "Las notas están desactivadas en Marplanner, así que no puedo apuntarlas.",
      oneThingAtATime: "Consultar un día o deshacer, mejor en un mensaje aparte.",
      unknownAction: "No he entendido qué cambio quieres hacer.",
    },
  },
  en: {
    briefingsTitle: (date: string) => `Briefings for ${date}`,
    noBriefingMembers: "Nobody has the daily briefing switched on in Marplanner.",
    view: "View",
    regenerate: "🔄 Regenerate",
    print: "🖨️ Print",
    printAll: "🖨️ Print all",
    regenerateAll: "🔄 Regenerate all",
    generate: "Generate",
    toTomorrow: "Tomorrow →",
    toToday: "← Today",
    briefingsButton: "📄 Briefings",
    rendering: (name: string) =>
      `${name}'s briefing is still being drawn. Try again in a few seconds.`,
    missingBriefing: (name: string) => `${name} has no briefing for that day yet.`,
    noRaster: (name: string) =>
      `${name}'s briefing has no image: images are dropped after 14 days, or drawing failed. Regenerate it for a new one.`,
    paused: (name: string) => `${name}'s briefing is paused that day.`,
    regeneratedAll: "Briefings regenerated.",
    busy: "The briefings are already being generated. Try again in a moment.",
    pdf: "📄 PDF",
    queued: (names: string) => `Sent to the printer: ${names}. I'll tell you when it's out.`,
    printed: (names: string) => `🖨️ Printed: ${names}.`,
    printFailed: (name: string, reason: string) =>
      `${name} could not be printed${reason ? ` (${reason})` : ""}.`,
    printWaiting: (names: string) =>
      `${names} is still at the printer after 3 minutes. Check that it is on and has paper.`,
    printerStopped: "The printer has stopped: is it out of paper or jammed?",
    printerUnreachable: "I can't find the printer. Is it on and connected to the wifi?",
    lowInk: "The printer reports that ink is low.",
    noPrinter: "No printer is configured, so here is the PDF to print from your phone.",
    pdfCaption: (name: string, date: string) => `${name} · ${date}. Open it and tap Share → Print.`,
    goodMorning: "Good morning. Here is today:",
    commands: {
      resumenes: "View, regenerate or print the briefings",
      hoy: "What's on today",
      start: "What I can do",
    },
    help: 'Send me a message or a voice note with a change for one day:\n• "pizza for dinner tomorrow"\n• "Ana has the dentist on Thursday at 17:00"\n• "note for Leo: bring the tracksuit"\n\nAlso: "what\'s on tomorrow?" and "undo the last one".\n\n/resumenes to view, regenerate or print the briefings, and /hoy for today.',
    saved: "Saved:",
    undo: "Undo",
    undone: "Undone.",
    nothingToUndo: "There is nothing to undo.",
    alreadyUndone: "That was already undone.",
    notLatest: "Only the latest change can be undone.",
    allDay: "all day",
    instead: (labels: string) => `instead of ${labels}`,
    also: "as well as the planned meal",
    replacesNote: "replaces the previous note",
    noteFor: (name: string) => `Note for ${name}`,
    changedSince: (what: string) => `${what}: changed since, so I left it.`,
    goneSince: (what: string) => `${what}: already gone.`,
    meal: (slot: string, date: string) => `${slot} on ${date}`,
    event: "Appointment",
    note: (name: string, date: string) => `Note for ${name} on ${date}`,
    dayEmpty: "Nothing planned.",
    events: "Agenda",
    menu: "Menu",
    notes: "Notes",
    skipped: "dropped this day",
    voiceTooLong: "That voice note is too long; send one under two minutes.",
    unsupported: "I only understand text messages and voice notes.",
    failedMarplanner: "I can't reach Marplanner right now. Nothing was saved.",
    failedModel: "The service that reads messages is not answering right now. Nothing was saved.",
    rateLimited: "I hit the usage limit of the service that reads messages. Try again later.",
    failedVoice: "I couldn't transcribe the voice note.",
    failedTelegram: "I couldn't download the voice note from Telegram.",
    problem: {
      unknownMember: (name: string) => `I don't know who "${name}" is. Who is it for?`,
      ambiguousMember: (name: string, candidates: string) =>
        `"${name}" could be ${candidates}. Which one?`,
      badDate: "I didn't get the date. Which day?",
      pastDate: (date: string) => `${date} has already passed. Which day did you mean?`,
      badSlot: "Which meal: breakfast, lunch, snack or dinner?",
      badTime: "I didn't get the time. At what time?",
      emptyText: "The text is missing. What should I write?",
      mealsInactive: "The menu is switched off in Marplanner, so I can't add meals.",
      notesInactive: "Notes are switched off in Marplanner, so I can't add them.",
      oneThingAtATime: "Please ask about a day or undo in a separate message.",
      unknownAction: "I didn't understand which change you want.",
    },
  },
};

export type Texts = (typeof TEXT)["es"];

export function texts(language: Language): Texts {
  return TEXT[language];
}

export function problemText(problem: Problem, language: Language): string {
  const p = texts(language).problem;
  switch (problem.code) {
    case "unknownMember":
      return p.unknownMember(problem.name);
    case "ambiguousMember":
      return p.ambiguousMember(problem.name, problem.candidates.join(", "));
    case "pastDate":
      return p.pastDate(longDate(problem.date, language));
    default:
      return p[problem.code];
  }
}

function names(ids: readonly string[], members: readonly Member[]): string {
  return ids.map((id) => members.find((member) => member.id === id)?.displayName ?? id).join(", ");
}

function changeLine(saved: Saved, language: Language, members: readonly Member[]): string {
  const t = texts(language);
  const change: Change = saved.change;
  const day = longDate(change.date, language);
  switch (change.type) {
    case "meal": {
      const extra =
        change.mode === "also"
          ? ` <i>(${t.also})</i>`
          : saved.replaced.length
            ? ` <i>(${escape(t.instead(saved.replaced.join(", ")))})</i>`
            : "";
      return `• <b>${escape(t.meal(slotName(change.slot, language), day))}</b>: ${escape(change.text)}${extra}`;
    }
    case "event": {
      const when = change.time ?? t.allDay;
      const who = change.memberIds.length ? ` · ${escape(names(change.memberIds, members))}` : "";
      return `• <b>${t.event}</b> · ${escape(capitalize(day))}, ${when}: ${escape(change.title)}${who}`;
    }
    case "note": {
      const extra = saved.overwrote === null ? "" : ` <i>(${t.replacesNote})</i>`;
      return `• <b>${escape(t.note(names([change.memberId], members), day))}</b>: ${escape(change.text)}${extra}`;
    }
  }
}

export function savedText(
  saved: readonly Saved[],
  language: Language,
  members: readonly Member[]
): string {
  return [texts(language).saved, ...saved.map((item) => changeLine(item, language, members))].join(
    "\n"
  );
}

function itemName(item: UndoItem, language: Language, members: readonly Member[]): string {
  const t = texts(language);
  switch (item.type) {
    case "meal":
      return capitalize(longDate(item.date, language));
    case "event":
      return t.event;
    case "note":
      return t.note(names([item.memberId], members), longDate(item.date, language));
  }
}

export function undoText(
  results: readonly { item: UndoItem; outcome: ItemOutcome }[],
  language: Language,
  members: readonly Member[]
): string {
  const t = texts(language);
  const lines = results
    .filter((result) => result.outcome !== "reverted")
    .map((result) => {
      const what = escape(itemName(result.item, language, members));
      return result.outcome === "changed" ? t.changedSince(what) : t.goneSince(what);
    });
  return [t.undone, ...lines].join("\n");
}
