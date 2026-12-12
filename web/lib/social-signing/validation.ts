import { z } from "zod";

export const publicId = z.uuid().regex(/^[0-9a-f-]+$/);
export const safeText = (value: string) => value.isWellFormed() && !/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\p{Cf}]/u.test(value);
