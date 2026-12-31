import { formatName } from "./format.js";

if (formatName("ada") !== "ADA") throw new Error("formatName");
