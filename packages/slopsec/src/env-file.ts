import { readFile } from "node:fs/promises";
import { parse } from "dotenv";

/** Add a file's assignments to `target`. A missing file adds nothing. */
export async function loadEnvFile(filePath: string, target: NodeJS.ProcessEnv): Promise<void> {
  try {
    Object.assign(target, parse(await readFile(filePath, "utf8")));
  } catch (error: any) {
    if (error?.code !== "ENOENT") throw error;
  }
}
