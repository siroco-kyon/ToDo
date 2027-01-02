import * as HolidayJp from '@holiday-jp/holiday_jp'

// 祝日のライブラリは大きいので、使う画面が出てから動的に読み込む（hooks/useOffDays.ts）。
// ライブラリを直接読み込むと、ビルドで出力の名前が変わり、読めなかったあとに別の URL で読み直せない
const library = ((HolidayJp as { default?: unknown }).default ?? HolidayJp) as { holidays: Record<string, { name: string }> }

/** 日付 → 祝日の名前 */
export const holidayNames: ReadonlyMap<string, string> = new Map(Object.entries(library.holidays).map(([date, holiday]) => [date, holiday.name]))
