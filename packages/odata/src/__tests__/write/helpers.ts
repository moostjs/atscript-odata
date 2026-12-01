import type { ServiceModel } from "../../edm/model";
import { ODataWriteError } from "../../write";
import { model } from "../codec/helpers";

export * from "../codec/helpers";

export const taskService = (): ServiceModel => model("task-service-v4.xml");
export const invoices = (): ServiceModel => model("post-functions-v2.xml");
export const demoV2 = (): ServiceModel => model("odata-v2-with-actions.xml");

/** Runs `run` and returns the write error it throws. */
export function writeError(run: () => unknown): ODataWriteError {
  try {
    run();
  } catch (error) {
    if (error instanceof ODataWriteError) return error;
    throw error;
  }
  throw new Error("Expected an ODataWriteError");
}
