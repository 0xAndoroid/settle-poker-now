const DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const DAY_AND_YEAR = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});
const TIME = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });

/** `Dec 24`, with the year once it is not this one. */
export function formatDay(ms: number): string {
  const thisYear = new Date(ms).getFullYear() === new Date().getFullYear();
  return (thisYear ? DAY : DAY_AND_YEAR).format(ms);
}

/** `6:29 PM` */
export function formatTime(ms: number): string {
  return TIME.format(ms);
}
