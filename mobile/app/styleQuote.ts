import type { TrialPayment } from "./trialCloud";

type QuoteInput = {
  subscribed?: boolean; signedIn: boolean; hasPhoto: boolean; balance: number; daily: boolean; price: number; pending: boolean;
};

export function styleQuote(props: QuoteInput, payment: TrialPayment) {
  const selectable = props.signedIn && props.daily && !props.subscribed && props.balance > 0;
  const free = props.daily && (!selectable || payment === "included");
  const price = free ? 0 : props.price;
  const showQuote = props.hasPhoto && props.signedIn;
  let label = price > props.balance ? `${price - props.balance} 크레딧 모자라요 · 크레딧 추가` : `${price} 크레딧 · 만들기`;
  if (free) label = "오늘의 1장 · 만들기";
  if (!props.signedIn) label = "만들기";
  if (!props.hasPhoto) label = "사진 고르기";
  if (props.pending) label = "만드는 중";
  return { selectable, showQuote, price, label, charge: selectable ? payment : "included" as const };
}
