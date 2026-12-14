import { act, renderHook } from '@testing-library/react';
import { expect, test } from 'vitest';
import { parseMoneyCents } from '../parse-money-cents';
import { useMoneyInput } from '../use-money-input';

test('money drafts retain their numeric amount across decimal and grouping language changes', () => {
  const { result, rerender } = renderHook(
    ({ locale }) => useMoneyInput({ initialValue: '25', locale, parse: parseMoneyCents }),
    { initialProps: { locale: 'en' } },
  );
  act(() => result.current.change('1,234.56'));
  rerender({ locale: 'de' });
  expect(result.current.value).toBe('1234,56');
  expect(result.current.cents).toBe(123456);
  act(() => result.current.change('12,34'));
  rerender({ locale: 'en' });
  expect(result.current.value).toBe('12.34');
  expect(result.current.cents).toBe(1234);
  rerender({ locale: 'fr' });
  expect(result.current.value).toBe('12,34');
  expect(result.current.cents).toBe(1234);
});

test('invalid money drafts remain invalid after switching to a language that would accept their separators', () => {
  const { result, rerender } = renderHook(
    ({ locale }) => useMoneyInput({ initialValue: '25', locale, parse: parseMoneyCents }),
    { initialProps: { locale: 'en' } },
  );
  act(() => result.current.change('12,34'));
  expect(result.current.cents).toBeNull();
  rerender({ locale: 'de' });
  expect(result.current.value).toBe('12,34');
  expect(result.current.cents).toBeNull();
  act(() => result.current.change('12,34'));
  expect(result.current.cents).toBe(1234);
});

test('canonical amounts restored in a comma language keep their original cents before local editing', () => {
  const { result } = renderHook(() =>
    useMoneyInput({
      initialValue: '20.01',
      initialLocale: 'en',
      locale: 'de',
      parse: parseMoneyCents,
    }),
  );
  expect(result.current.value).toBe('20,01');
  expect(result.current.cents).toBe(2001);
  act(() => result.current.change('20,02'));
  expect(result.current.cents).toBe(2002);
});
