import { z } from "zod";
export const currencySchema = z.string().regex(/^[A-Z]{3,8}$/);
export const atomsSchema = z.string().regex(/^(0|[1-9][0-9]{0,37})$/);
export const quantityStringSchema = z.string().regex(/^(0|[1-9][0-9]{0,37})(\.[0-9]{1,18})?$/);
