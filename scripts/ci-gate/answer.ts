// GitHub の応答の値を、型を確かめて受け取る。

/**
 * 値を object として受け取る。
 *
 * @param value - 応答の値
 * @param name - 例外に出す項目の名前
 * @returns 渡された値
 * @throws object でないとき
 */
export function asRecord(value: unknown, name: string): Readonly<Record<string, unknown>> {
  if (typeof value !== "object" || value === null) {
    throw new TypeError(`${name} が object として読めません`);
  }
  return value as Readonly<Record<string, unknown>>;
}

/**
 * 値を数として受け取る。
 *
 * @param value - 応答の値
 * @param name - 例外に出す項目の名前
 * @returns 渡された値
 * @throws 数でないとき
 */
export function asNumber(value: unknown, name: string): number {
  if (typeof value !== "number") throw new TypeError(`${name} が数として読めません`);
  return value;
}

/**
 * 値を文字列として受け取る。
 *
 * @param value - 応答の値
 * @param name - 例外に出す項目の名前
 * @returns 渡された値
 * @throws 文字列でないとき
 */
export function asString(value: unknown, name: string): string {
  if (typeof value !== "string") throw new TypeError(`${name} が文字列として読めません`);
  return value;
}

/**
 * 値を配列として受け取る。
 *
 * @param value - 応答の値
 * @param name - 例外に出す項目の名前
 * @returns 渡された値
 * @throws 配列でないとき
 */
export function asArray(value: unknown, name: string): readonly unknown[] {
  if (!Array.isArray(value)) throw new TypeError(`${name} が配列として読めません`);
  return value;
}

/**
 * 値を時刻として受け取る。
 *
 * @param value - 応答の値
 * @param name - 例外に出す項目の名前
 * @returns ミリ秒の時刻
 * @throws 時刻でないとき
 */
export function asTime(value: unknown, name: string): number {
  const time = Date.parse(asString(value, name));
  if (Number.isNaN(time)) throw new TypeError(`${name} が時刻として読めません`);
  return time;
}
