const moment = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});
const day = new Intl.DateTimeFormat(undefined, { dateStyle: "long" });

/** When something was saved, as the reader writes a day and a time. */
export const savedOn = (at: string) => moment.format(new Date(at));
/** The day alone. */
export const savedDay = (at: string) => day.format(new Date(at));
