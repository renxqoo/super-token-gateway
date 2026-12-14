import type { z } from "zod";

type WithUndefinedOptional<T> = T extends readonly (infer U)[]
  ? readonly WithUndefinedOptional<U>[]
  : T extends (...args: never[]) => unknown
    ? T
    : T extends object
      ? {
          [K in keyof T]: undefined extends T[K]
            ? WithUndefinedOptional<Exclude<T[K], undefined>> | undefined
            : WithUndefinedOptional<T[K]>;
        }
      : T;

type NonUnknownRequiredKeys<T> = {
  [K in keyof T]-?: unknown extends T[K]
    ? never
    : Record<never, never> extends Pick<T, K>
      ? never
      : K;
}[keyof T];

type SameSet<A, B> = [Exclude<A, B>, Exclude<B, A>] extends [never, never] ? true : false;

type ExactObjectShape<Expected, Output> =
  SameSet<keyof Expected, keyof Output> extends true
    ? SameSet<NonUnknownRequiredKeys<Expected>, NonUnknownRequiredKeys<Output>>
    : false;

export type ExactSchemaFor<Expected, Output> =
  ExactObjectShape<Expected, Output> extends true
    ? z.ZodType<WithUndefinedOptional<Expected>>
    : never;

type ExactUnionBranches<Expected, Output, Tag extends keyof Expected & keyof Output> =
  SameSet<Expected[Tag], Output[Tag]> extends true
    ? {
        [V in Expected[Tag] & PropertyKey]: ExactObjectShape<
          Extract<Expected, Record<Tag, V>>,
          Extract<Output, Record<Tag, V>>
        >;
      }[Expected[Tag] & PropertyKey] extends true
      ? true
      : false
    : false;

export type ExactDiscriminatedUnionSchemaFor<
  Expected,
  Output,
  Tag extends keyof Expected & keyof Output,
> =
  ExactUnionBranches<Expected, Output, Tag> extends true
    ? z.ZodType<WithUndefinedOptional<Expected>>
    : never;
