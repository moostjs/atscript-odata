import { isODataError, type ODataCallInit, type ODataService } from "@atscript/odata";

/** Counts up, so that what happened later has the higher number. */
let clock = 0;

/** The number of this moment, higher than that of every one before it. */
export const moment = (): number => ++clock;

/** A question on its way to a service. */
interface Question {
  /** The {@link moment} it was sent; `Infinity` until then. */
  sentAt: number;
  answer: Promise<void>;
}

/** What is known of whether a service answers. */
interface Presence {
  /** When the last question that has an answer was sent. */
  askedAt: number;
  question?: Question;
}

const presences = new WeakMap<ODataService, Presence>();

/** What a gateway or proxy says when the service behind it is gone. */
const GONE: ReadonlySet<number> = new Set([502, 503, 504]);

/**
 * The service has answered, if only to refuse: the calls that follow say what is wrong. Status `0`:
 * there was no answer.
 */
const isAnswer = (error: unknown): boolean =>
  isODataError(error) && error.status !== 0 && !GONE.has(error.status);

/**
 * Asks the service whether it is there, with a `HEAD` of its root, the request a CSRF token is
 * fetched with: SAP and other services take it on OData v2 and v4, and one that does not has
 * answered too. `undefined` when it has answered a question sent after `since` (a {@link moment}).
 *
 * One request serves everyone who wants to know about a time before it is sent, which is at the end
 * of the current pass. A later question gets a request of its own, since one on its way may hang on
 * a connection that is lost. A failure is not kept.
 *
 * @throws `ODataError` when there is no answer, or one of {@link GONE}.
 */
export function askService(
  service: ODataService,
  since: number,
  init: () => ODataCallInit,
): Promise<void> | undefined {
  const presence = presences.get(service) ?? { askedAt: 0 };
  presences.set(service, presence);
  if (presence.askedAt > since) return undefined;
  if (presence.question && presence.question.sentAt > since) return presence.question.answer;
  const ask = async (): Promise<void> => {
    await Promise.resolve();
    question.sentAt = moment();
    try {
      await service.transport.send({ method: "HEAD", path: "" }, init());
    } catch (error) {
      if (!isAnswer(error)) throw error;
    } finally {
      if (presence.question === question) delete presence.question;
    }
    presence.askedAt = Math.max(presence.askedAt, question.sentAt);
  };
  const question: Question = { sentAt: Infinity, answer: ask() };
  presence.question = question;
  return question.answer;
}
