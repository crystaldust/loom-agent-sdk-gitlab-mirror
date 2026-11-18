import { c as _c } from "react/compiler-runtime";
import React from 'react';
import { Box, Text } from '../../ink.js';
import { FeedbackSurveyView, isValidResponseInput } from './FeedbackSurveyView.js';
import type { TranscriptShareResponse } from './TranscriptSharePrompt.js';
import { TranscriptSharePrompt } from './TranscriptSharePrompt.js';
import type { FeedbackSurveyResponse } from './utils.js';
type Props = {
  state: 'closed' | 'open' | 'thanks' | 'transcript_prompt' | 'submitting' | 'submitted';
  lastResponse: FeedbackSurveyResponse | null;
  handleSelect: (selected: FeedbackSurveyResponse) => void;
  handleTranscriptSelect?: (selected: TranscriptShareResponse) => void;
  inputValue: string;
  setInputValue: (value: string) => void;
  message?: string;
};
export function FeedbackSurvey(t0) {
  const $ = _c(16);
  const {
    state,
    lastResponse,
    handleSelect,
    handleTranscriptSelect,
    inputValue,
    setInputValue,
    message
  } = t0;
  if (state === "closed") {
    return null;
  }
  if (state === "thanks") {
    let t1;
    if ($[0] === Symbol.for("react.memo_cache_sentinel")) {
      t1 = <FeedbackSurveyThanks />;
      $[0] = t1;
    } else {
      t1 = $[0];
    }
    return t1;
  }
  if (state === "submitted") {
    let t1;
    if ($[5] === Symbol.for("react.memo_cache_sentinel")) {
      t1 = <Box marginTop={1}><Text color="success">{"\u2713"} Thanks for sharing your transcript!</Text></Box>;
      $[5] = t1;
    } else {
      t1 = $[5];
    }
    return t1;
  }
  if (state === "submitting") {
    let t1;
    if ($[6] === Symbol.for("react.memo_cache_sentinel")) {
      t1 = <Box marginTop={1}><Text dimColor={true}>Sharing transcript{"\u2026"}</Text></Box>;
      $[6] = t1;
    } else {
      t1 = $[6];
    }
    return t1;
  }
  if (state === "transcript_prompt") {
    if (!handleTranscriptSelect) {
      return null;
    }
    if (inputValue && !["1", "2", "3"].includes(inputValue)) {
      return null;
    }
    let t1;
    if ($[7] !== handleTranscriptSelect || $[8] !== inputValue || $[9] !== setInputValue) {
      t1 = <TranscriptSharePrompt onSelect={handleTranscriptSelect} inputValue={inputValue} setInputValue={setInputValue} />;
      $[7] = handleTranscriptSelect;
      $[8] = inputValue;
      $[9] = setInputValue;
      $[10] = t1;
    } else {
      t1 = $[10];
    }
    return t1;
  }
  if (inputValue && !isValidResponseInput(inputValue)) {
    return null;
  }
  let t1;
  if ($[11] !== handleSelect || $[12] !== inputValue || $[13] !== message || $[14] !== setInputValue) {
    t1 = <FeedbackSurveyView onSelect={handleSelect} inputValue={inputValue} setInputValue={setInputValue} message={message} />;
    $[11] = handleSelect;
    $[12] = inputValue;
    $[13] = message;
    $[14] = setInputValue;
    $[15] = t1;
  } else {
    t1 = $[15];
  }
  return t1;
}
function FeedbackSurveyThanks() {
  const $ = _c(2);
  let t0;
  if ($[0] === Symbol.for("react.memo_cache_sentinel")) {
    t0 = <Box marginTop={1} flexDirection="column"><Text color="success">Thanks for the feedback!</Text></Box>;
    $[0] = t0;
  } else {
    t0 = $[0];
  }
  return t0;
}
//# sourceMappingURL=data:application/json;charset=utf-8;base64,eyJ2ZXJzaW9uIjozLCJuYW1lcyI6W10sInNvdXJjZXMiOlsiRmVlZGJhY2tTdXJ2ZXkudHN4Il0sInNvdXJjZXNDb250ZW50IjpbImltcG9ydCB7IGMgYXMgX2MgfSBmcm9tIFwicmVhY3QvY29tcGlsZXItcnVudGltZVwiO1xuaW1wb3J0IFJlYWN0IGZyb20gJ3JlYWN0JztcbmltcG9ydCB7IEJveCwgVGV4dCB9IGZyb20gJy4uLy4uL2luay5qcyc7XG5pbXBvcnQgeyBGZWVkYmFja1N1cnZleVZpZXcsIGlzVmFsaWRSZXNwb25zZUlucHV0IH0gZnJvbSAnLi9GZWVkYmFja1N1cnZleVZpZXcuanMnO1xuaW1wb3J0IHR5cGUgeyBUcmFuc2NyaXB0U2hhcmVSZXNwb25zZSB9IGZyb20gJy4vVHJhbnNjcmlwdFNoYXJlUHJvbXB0LmpzJztcbmltcG9ydCB7IFRyYW5zY3JpcHRTaGFyZVByb21wdCB9IGZyb20gJy4vVHJhbnNjcmlwdFNoYXJlUHJvbXB0LmpzJztcbmltcG9ydCB0eXBlIHsgRmVlZGJhY2tTdXJ2ZXlSZXNwb25zZSB9IGZyb20gJy4vdXRpbHMuanMnO1xudHlwZSBQcm9wcyA9IHtcbiAgc3RhdGU6ICdjbG9zZWQnIHwgJ29wZW4nIHwgJ3RoYW5rcycgfCAndHJhbnNjcmlwdF9wcm9tcHQnIHwgJ3N1Ym1pdHRpbmcnIHwgJ3N1Ym1pdHRlZCc7XG4gIGxhc3RSZXNwb25zZTogRmVlZGJhY2tTdXJ2ZXlSZXNwb25zZSB8IG51bGw7XG4gIGhhbmRsZVNlbGVjdDogKHNlbGVjdGVkOiBGZWVkYmFja1N1cnZleVJlc3BvbnNlKSA9PiB2b2lkO1xuICBoYW5kbGVUcmFuc2NyaXB0U2VsZWN0PzogKHNlbGVjdGVkOiBUcmFuc2NyaXB0U2hhcmVSZXNwb25zZSkgPT4gdm9pZDtcbiAgaW5wdXRWYWx1ZTogc3RyaW5nO1xuICBzZXRJbnB1dFZhbHVlOiAodmFsdWU6IHN0cmluZykgPT4gdm9pZDtcbiAgbWVzc2FnZT86IHN0cmluZztcbn07XG5leHBvcnQgZnVuY3Rpb24gRmVlZGJhY2tTdXJ2ZXkodDApIHtcbiAgY29uc3QgJCA9IF9jKDE2KTtcbiAgY29uc3Qge1xuICAgIHN0YXRlLFxuICAgIGxhc3RSZXNwb25zZSxcbiAgICBoYW5kbGVTZWxlY3QsXG4gICAgaGFuZGxlVHJhbnNjcmlwdFNlbGVjdCxcbiAgICBpbnB1dFZhbHVlLFxuICAgIHNldElucHV0VmFsdWUsXG4gICAgbWVzc2FnZVxuICB9ID0gdDA7XG4gIGlmIChzdGF0ZSA9PT0gXCJjbG9zZWRcIikge1xuICAgIHJldHVybiBudWxsO1xuICB9XG4gIGlmIChzdGF0ZSA9PT0gXCJ0aGFua3NcIikge1xuICAgIGxldCB0MTtcbiAgICBpZiAoJFswXSA9PT0gU3ltYm9sLmZvcihcInJlYWN0Lm1lbW9fY2FjaGVfc2VudGluZWxcIikpIHtcbiAgICAgIHQxID0gPEZlZWRiYWNrU3VydmV5VGhhbmtzIC8+O1xuICAgICAgJFswXSA9IHQxO1xuICAgIH0gZWxzZSB7XG4gICAgICB0MSA9ICRbMF07XG4gICAgfVxuICAgIHJldHVybiB0MTtcbiAgfVxuICBpZiAoc3RhdGUgPT09IFwic3VibWl0dGVkXCIpIHtcbiAgICBsZXQgdDE7XG4gICAgaWYgKCRbNV0gPT09IFN5bWJvbC5mb3IoXCJyZWFjdC5tZW1vX2NhY2hlX3NlbnRpbmVsXCIpKSB7XG4gICAgICB0MSA9IDxCb3ggbWFyZ2luVG9wPXsxfT48VGV4dCBjb2xvcj1cInN1Y2Nlc3NcIj57XCJcXHUyNzEzXCJ9IFRoYW5rcyBmb3Igc2hhcmluZyB5b3VyIHRyYW5zY3JpcHQhPC9UZXh0PjwvQm94PjtcbiAgICAgICRbNV0gPSB0MTtcbiAgICB9IGVsc2Uge1xuICAgICAgdDEgPSAkWzVdO1xuICAgIH1cbiAgICByZXR1cm4gdDE7XG4gIH1cbiAgaWYgKHN0YXRlID09PSBcInN1Ym1pdHRpbmdcIikge1xuICAgIGxldCB0MTtcbiAgICBpZiAoJFs2XSA9PT0gU3ltYm9sLmZvcihcInJlYWN0Lm1lbW9fY2FjaGVfc2VudGluZWxcIikpIHtcbiAgICAgIHQxID0gPEJveCBtYXJnaW5Ub3A9ezF9PjxUZXh0IGRpbUNvbG9yPXt0cnVlfT5TaGFyaW5nIHRyYW5zY3JpcHR7XCJcXHUyMDI2XCJ9PC9UZXh0PjwvQm94PjtcbiAgICAgICRbNl0gPSB0MTtcbiAgICB9IGVsc2Uge1xuICAgICAgdDEgPSAkWzZdO1xuICAgIH1cbiAgICByZXR1cm4gdDE7XG4gIH1cbiAgaWYgKHN0YXRlID09PSBcInRyYW5zY3JpcHRfcHJvbXB0XCIpIHtcbiAgICBpZiAoIWhhbmRsZVRyYW5zY3JpcHRTZWxlY3QpIHtcbiAgICAgIHJldHVybiBudWxsO1xuICAgIH1cbiAgICBpZiAoaW5wdXRWYWx1ZSAmJiAhW1wiMVwiLCBcIjJcIiwgXCIzXCJdLmluY2x1ZGVzKGlucHV0VmFsdWUpKSB7XG4gICAgICByZXR1cm4gbnVsbDtcbiAgICB9XG4gICAgbGV0IHQxO1xuICAgIGlmICgkWzddICE9PSBoYW5kbGVUcmFuc2NyaXB0U2VsZWN0IHx8ICRbOF0gIT09IGlucHV0VmFsdWUgfHwgJFs5XSAhPT0gc2V0SW5wdXRWYWx1ZSkge1xuICAgICAgdDEgPSA8VHJhbnNjcmlwdFNoYXJlUHJvbXB0IG9uU2VsZWN0PXtoYW5kbGVUcmFuc2NyaXB0U2VsZWN0fSBpbnB1dFZhbHVlPXtpbnB1dFZhbHVlfSBzZXRJbnB1dFZhbHVlPXtzZXRJbnB1dFZhbHVlfSAvPjtcbiAgICAgICRbN10gPSBoYW5kbGVUcmFuc2NyaXB0U2VsZWN0O1xuICAgICAgJFs4XSA9IGlucHV0VmFsdWU7XG4gICAgICAkWzldID0gc2V0SW5wdXRWYWx1ZTtcbiAgICAgICRbMTBdID0gdDE7XG4gICAgfSBlbHNlIHtcbiAgICAgIHQxID0gJFsxMF07XG4gICAgfVxuICAgIHJldHVybiB0MTtcbiAgfVxuICBpZiAoaW5wdXRWYWx1ZSAmJiAhaXNWYWxpZFJlc3BvbnNlSW5wdXQoaW5wdXRWYWx1ZSkpIHtcbiAgICByZXR1cm4gbnVsbDtcbiAgfVxuICBsZXQgdDE7XG4gIGlmICgkWzExXSAhPT0gaGFuZGxlU2VsZWN0IHx8ICRbMTJdICE9PSBpbnB1dFZhbHVlIHx8ICRbMTNdICE9PSBtZXNzYWdlIHx8ICRbMTRdICE9PSBzZXRJbnB1dFZhbHVlKSB7XG4gICAgdDEgPSA8RmVlZGJhY2tTdXJ2ZXlWaWV3IG9uU2VsZWN0PXtoYW5kbGVTZWxlY3R9IGlucHV0VmFsdWU9e2lucHV0VmFsdWV9IHNldElucHV0VmFsdWU9e3NldElucHV0VmFsdWV9IG1lc3NhZ2U9e21lc3NhZ2V9IC8+O1xuICAgICRbMTFdID0gaGFuZGxlU2VsZWN0O1xuICAgICRbMTJdID0gaW5wdXRWYWx1ZTtcbiAgICAkWzEzXSA9IG1lc3NhZ2U7XG4gICAgJFsxNF0gPSBzZXRJbnB1dFZhbHVlO1xuICAgICRbMTVdID0gdDE7XG4gIH0gZWxzZSB7XG4gICAgdDEgPSAkWzE1XTtcbiAgfVxuICByZXR1cm4gdDE7XG59XG5mdW5jdGlvbiBGZWVkYmFja1N1cnZleVRoYW5rcygpIHtcbiAgY29uc3QgJCA9IF9jKDIpO1xuICBsZXQgdDA7XG4gIGlmICgkWzBdID09PSBTeW1ib2wuZm9yKFwicmVhY3QubWVtb19jYWNoZV9zZW50aW5lbFwiKSkge1xuICAgIHQwID0gPEJveCBtYXJnaW5Ub3A9ezF9IGZsZXhEaXJlY3Rpb249XCJjb2x1bW5cIj48VGV4dCBjb2xvcj1cInN1Y2Nlc3NcIj5UaGFua3MgZm9yIHRoZSBmZWVkYmFjayE8L1RleHQ+PC9Cb3g+O1xuICAgICRbMF0gPSB0MDtcbiAgfSBlbHNlIHtcbiAgICB0MCA9ICRbMF07XG4gIH1cbiAgcmV0dXJuIHQwO1xufSJdLCJtYXBwaW5ncyI6IiIsImlnbm9yZUxpc3QiOltdfQ==