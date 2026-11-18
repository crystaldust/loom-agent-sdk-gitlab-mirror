import { c as _c } from "react/compiler-runtime";
import { feature } from 'bun:bundle';
import type { ToolResultBlockParam } from '@anthropic-ai/sdk/resources/index.mjs';
import * as React from 'react';
import { BULLET_OPERATOR } from '../../../constants/figures.js';
import { Text } from '../../../ink.js';
import { filterToolProgressMessages, type Tool, type Tools } from '../../../Tool.js';
import type { ProgressMessage } from '../../../types/message.js';
import { INTERRUPT_MESSAGE_FOR_TOOL_USE, isClassifierDenial, PLAN_REJECTION_PREFIX, REJECT_MESSAGE_WITH_REASON_PREFIX } from '../../../utils/messages.js';
import { FallbackToolUseErrorMessage } from '../../FallbackToolUseErrorMessage.js';
import { InterruptedByUser } from '../../InterruptedByUser.js';
import { MessageResponse } from '../../MessageResponse.js';
import { RejectedPlanMessage } from './RejectedPlanMessage.js';
import { RejectedToolUseMessage } from './RejectedToolUseMessage.js';
type Props = {
  progressMessagesForMessage: ProgressMessage[];
  tool?: Tool; // undefined when resuming an old conversation that uses an old tool
  tools: Tools;
  param: ToolResultBlockParam;
  verbose: boolean;
  isTranscriptMode?: boolean;
};
export function UserToolErrorMessage(t0) {
  const $ = _c(14);
  const {
    progressMessagesForMessage,
    tool,
    tools,
    param,
    verbose,
    isTranscriptMode
  } = t0;
  if (typeof param.content === "string" && param.content.includes(INTERRUPT_MESSAGE_FOR_TOOL_USE)) {
    let t1;
    if ($[0] === Symbol.for("react.memo_cache_sentinel")) {
      t1 = <MessageResponse height={1}><InterruptedByUser /></MessageResponse>;
      $[0] = t1;
    } else {
      t1 = $[0];
    }
    return t1;
  }
  if (typeof param.content === "string" && param.content.startsWith(PLAN_REJECTION_PREFIX)) {
    let t1;
    if ($[1] !== param.content) {
      t1 = param.content.substring(PLAN_REJECTION_PREFIX.length);
      $[1] = param.content;
      $[2] = t1;
    } else {
      t1 = $[2];
    }
    const planContent = t1;
    let t2;
    if ($[3] !== planContent) {
      t2 = <RejectedPlanMessage plan={planContent} />;
      $[3] = planContent;
      $[4] = t2;
    } else {
      t2 = $[4];
    }
    return t2;
  }
  if (typeof param.content === "string" && param.content.startsWith(REJECT_MESSAGE_WITH_REASON_PREFIX)) {
    let t1;
    if ($[5] === Symbol.for("react.memo_cache_sentinel")) {
      t1 = <RejectedToolUseMessage />;
      $[5] = t1;
    } else {
      t1 = $[5];
    }
    return t1;
  }
  if (feature("TRANSCRIPT_CLASSIFIER") && typeof param.content === "string" && isClassifierDenial(param.content)) {
    let t1;
    if ($[6] === Symbol.for("react.memo_cache_sentinel")) {
      t1 = <MessageResponse height={1}><Text dimColor={true}>Denied by auto mode classifier {BULLET_OPERATOR} adjust the request and try again</Text></MessageResponse>;
      $[6] = t1;
    } else {
      t1 = $[6];
    }
    return t1;
  }
  let t1;
  if ($[7] !== isTranscriptMode || $[8] !== param.content || $[9] !== progressMessagesForMessage || $[10] !== tool || $[11] !== tools || $[12] !== verbose) {
    t1 = tool?.renderToolUseErrorMessage?.(param.content, {
      progressMessagesForMessage: filterToolProgressMessages(progressMessagesForMessage),
      tools,
      verbose,
      isTranscriptMode
    }) ?? <FallbackToolUseErrorMessage result={param.content} verbose={verbose} />;
    $[7] = isTranscriptMode;
    $[8] = param.content;
    $[9] = progressMessagesForMessage;
    $[10] = tool;
    $[11] = tools;
    $[12] = verbose;
    $[13] = t1;
  } else {
    t1 = $[13];
  }
  return t1;
}
//# sourceMappingURL=data:application/json;charset=utf-8;base64,eyJ2ZXJzaW9uIjozLCJuYW1lcyI6W10sInNvdXJjZXMiOlsiVXNlclRvb2xFcnJvck1lc3NhZ2UudHN4Il0sInNvdXJjZXNDb250ZW50IjpbImltcG9ydCB7IGMgYXMgX2MgfSBmcm9tIFwicmVhY3QvY29tcGlsZXItcnVudGltZVwiO1xuaW1wb3J0IHsgZmVhdHVyZSB9IGZyb20gJ2J1bjpidW5kbGUnO1xuaW1wb3J0IHR5cGUgeyBUb29sUmVzdWx0QmxvY2tQYXJhbSB9IGZyb20gJ0BhbnRocm9waWMtYWkvc2RrL3Jlc291cmNlcy9pbmRleC5tanMnO1xuaW1wb3J0ICogYXMgUmVhY3QgZnJvbSAncmVhY3QnO1xuaW1wb3J0IHsgQlVMTEVUX09QRVJBVE9SIH0gZnJvbSAnLi4vLi4vLi4vY29uc3RhbnRzL2ZpZ3VyZXMuanMnO1xuaW1wb3J0IHsgVGV4dCB9IGZyb20gJy4uLy4uLy4uL2luay5qcyc7XG5pbXBvcnQgeyBmaWx0ZXJUb29sUHJvZ3Jlc3NNZXNzYWdlcywgdHlwZSBUb29sLCB0eXBlIFRvb2xzIH0gZnJvbSAnLi4vLi4vLi4vVG9vbC5qcyc7XG5pbXBvcnQgdHlwZSB7IFByb2dyZXNzTWVzc2FnZSB9IGZyb20gJy4uLy4uLy4uL3R5cGVzL21lc3NhZ2UuanMnO1xuaW1wb3J0IHsgSU5URVJSVVBUX01FU1NBR0VfRk9SX1RPT0xfVVNFLCBpc0NsYXNzaWZpZXJEZW5pYWwsIFBMQU5fUkVKRUNUSU9OX1BSRUZJWCwgUkVKRUNUX01FU1NBR0VfV0lUSF9SRUFTT05fUFJFRklYIH0gZnJvbSAnLi4vLi4vLi4vdXRpbHMvbWVzc2FnZXMuanMnO1xuaW1wb3J0IHsgRmFsbGJhY2tUb29sVXNlRXJyb3JNZXNzYWdlIH0gZnJvbSAnLi4vLi4vRmFsbGJhY2tUb29sVXNlRXJyb3JNZXNzYWdlLmpzJztcbmltcG9ydCB7IEludGVycnVwdGVkQnlVc2VyIH0gZnJvbSAnLi4vLi4vSW50ZXJydXB0ZWRCeVVzZXIuanMnO1xuaW1wb3J0IHsgTWVzc2FnZVJlc3BvbnNlIH0gZnJvbSAnLi4vLi4vTWVzc2FnZVJlc3BvbnNlLmpzJztcbmltcG9ydCB7IFJlamVjdGVkUGxhbk1lc3NhZ2UgfSBmcm9tICcuL1JlamVjdGVkUGxhbk1lc3NhZ2UuanMnO1xuaW1wb3J0IHsgUmVqZWN0ZWRUb29sVXNlTWVzc2FnZSB9IGZyb20gJy4vUmVqZWN0ZWRUb29sVXNlTWVzc2FnZS5qcyc7XG50eXBlIFByb3BzID0ge1xuICBwcm9ncmVzc01lc3NhZ2VzRm9yTWVzc2FnZTogUHJvZ3Jlc3NNZXNzYWdlW107XG4gIHRvb2w/OiBUb29sOyAvLyB1bmRlZmluZWQgd2hlbiByZXN1bWluZyBhbiBvbGQgY29udmVyc2F0aW9uIHRoYXQgdXNlcyBhbiBvbGQgdG9vbFxuICB0b29sczogVG9vbHM7XG4gIHBhcmFtOiBUb29sUmVzdWx0QmxvY2tQYXJhbTtcbiAgdmVyYm9zZTogYm9vbGVhbjtcbiAgaXNUcmFuc2NyaXB0TW9kZT86IGJvb2xlYW47XG59O1xuZXhwb3J0IGZ1bmN0aW9uIFVzZXJUb29sRXJyb3JNZXNzYWdlKHQwKSB7XG4gIGNvbnN0ICQgPSBfYygxNCk7XG4gIGNvbnN0IHtcbiAgICBwcm9ncmVzc01lc3NhZ2VzRm9yTWVzc2FnZSxcbiAgICB0b29sLFxuICAgIHRvb2xzLFxuICAgIHBhcmFtLFxuICAgIHZlcmJvc2UsXG4gICAgaXNUcmFuc2NyaXB0TW9kZVxuICB9ID0gdDA7XG4gIGlmICh0eXBlb2YgcGFyYW0uY29udGVudCA9PT0gXCJzdHJpbmdcIiAmJiBwYXJhbS5jb250ZW50LmluY2x1ZGVzKElOVEVSUlVQVF9NRVNTQUdFX0ZPUl9UT09MX1VTRSkpIHtcbiAgICBsZXQgdDE7XG4gICAgaWYgKCRbMF0gPT09IFN5bWJvbC5mb3IoXCJyZWFjdC5tZW1vX2NhY2hlX3NlbnRpbmVsXCIpKSB7XG4gICAgICB0MSA9IDxNZXNzYWdlUmVzcG9uc2UgaGVpZ2h0PXsxfT48SW50ZXJydXB0ZWRCeVVzZXIgLz48L01lc3NhZ2VSZXNwb25zZT47XG4gICAgICAkWzBdID0gdDE7XG4gICAgfSBlbHNlIHtcbiAgICAgIHQxID0gJFswXTtcbiAgICB9XG4gICAgcmV0dXJuIHQxO1xuICB9XG4gIGlmICh0eXBlb2YgcGFyYW0uY29udGVudCA9PT0gXCJzdHJpbmdcIiAmJiBwYXJhbS5jb250ZW50LnN0YXJ0c1dpdGgoUExBTl9SRUpFQ1RJT05fUFJFRklYKSkge1xuICAgIGxldCB0MTtcbiAgICBpZiAoJFsxXSAhPT0gcGFyYW0uY29udGVudCkge1xuICAgICAgdDEgPSBwYXJhbS5jb250ZW50LnN1YnN0cmluZyhQTEFOX1JFSkVDVElPTl9QUkVGSVgubGVuZ3RoKTtcbiAgICAgICRbMV0gPSBwYXJhbS5jb250ZW50O1xuICAgICAgJFsyXSA9IHQxO1xuICAgIH0gZWxzZSB7XG4gICAgICB0MSA9ICRbMl07XG4gICAgfVxuICAgIGNvbnN0IHBsYW5Db250ZW50ID0gdDE7XG4gICAgbGV0IHQyO1xuICAgIGlmICgkWzNdICE9PSBwbGFuQ29udGVudCkge1xuICAgICAgdDIgPSA8UmVqZWN0ZWRQbGFuTWVzc2FnZSBwbGFuPXtwbGFuQ29udGVudH0gLz47XG4gICAgICAkWzNdID0gcGxhbkNvbnRlbnQ7XG4gICAgICAkWzRdID0gdDI7XG4gICAgfSBlbHNlIHtcbiAgICAgIHQyID0gJFs0XTtcbiAgICB9XG4gICAgcmV0dXJuIHQyO1xuICB9XG4gIGlmICh0eXBlb2YgcGFyYW0uY29udGVudCA9PT0gXCJzdHJpbmdcIiAmJiBwYXJhbS5jb250ZW50LnN0YXJ0c1dpdGgoUkVKRUNUX01FU1NBR0VfV0lUSF9SRUFTT05fUFJFRklYKSkge1xuICAgIGxldCB0MTtcbiAgICBpZiAoJFs1XSA9PT0gU3ltYm9sLmZvcihcInJlYWN0Lm1lbW9fY2FjaGVfc2VudGluZWxcIikpIHtcbiAgICAgIHQxID0gPFJlamVjdGVkVG9vbFVzZU1lc3NhZ2UgLz47XG4gICAgICAkWzVdID0gdDE7XG4gICAgfSBlbHNlIHtcbiAgICAgIHQxID0gJFs1XTtcbiAgICB9XG4gICAgcmV0dXJuIHQxO1xuICB9XG4gIGlmIChmZWF0dXJlKFwiVFJBTlNDUklQVF9DTEFTU0lGSUVSXCIpICYmIHR5cGVvZiBwYXJhbS5jb250ZW50ID09PSBcInN0cmluZ1wiICYmIGlzQ2xhc3NpZmllckRlbmlhbChwYXJhbS5jb250ZW50KSkge1xuICAgIGxldCB0MTtcbiAgICBpZiAoJFs2XSA9PT0gU3ltYm9sLmZvcihcInJlYWN0Lm1lbW9fY2FjaGVfc2VudGluZWxcIikpIHtcbiAgICAgIHQxID0gPE1lc3NhZ2VSZXNwb25zZSBoZWlnaHQ9ezF9PjxUZXh0IGRpbUNvbG9yPXt0cnVlfT5EZW5pZWQgYnkgYXV0byBtb2RlIGNsYXNzaWZpZXIge0JVTExFVF9PUEVSQVRPUn0gYWRqdXN0IHRoZSByZXF1ZXN0IGFuZCB0cnkgYWdhaW48L1RleHQ+PC9NZXNzYWdlUmVzcG9uc2U+O1xuICAgICAgJFs2XSA9IHQxO1xuICAgIH0gZWxzZSB7XG4gICAgICB0MSA9ICRbNl07XG4gICAgfVxuICAgIHJldHVybiB0MTtcbiAgfVxuICBsZXQgdDE7XG4gIGlmICgkWzddICE9PSBpc1RyYW5zY3JpcHRNb2RlIHx8ICRbOF0gIT09IHBhcmFtLmNvbnRlbnQgfHwgJFs5XSAhPT0gcHJvZ3Jlc3NNZXNzYWdlc0Zvck1lc3NhZ2UgfHwgJFsxMF0gIT09IHRvb2wgfHwgJFsxMV0gIT09IHRvb2xzIHx8ICRbMTJdICE9PSB2ZXJib3NlKSB7XG4gICAgdDEgPSB0b29sPy5yZW5kZXJUb29sVXNlRXJyb3JNZXNzYWdlPy4ocGFyYW0uY29udGVudCwge1xuICAgICAgcHJvZ3Jlc3NNZXNzYWdlc0Zvck1lc3NhZ2U6IGZpbHRlclRvb2xQcm9ncmVzc01lc3NhZ2VzKHByb2dyZXNzTWVzc2FnZXNGb3JNZXNzYWdlKSxcbiAgICAgIHRvb2xzLFxuICAgICAgdmVyYm9zZSxcbiAgICAgIGlzVHJhbnNjcmlwdE1vZGVcbiAgICB9KSA/PyA8RmFsbGJhY2tUb29sVXNlRXJyb3JNZXNzYWdlIHJlc3VsdD17cGFyYW0uY29udGVudH0gdmVyYm9zZT17dmVyYm9zZX0gLz47XG4gICAgJFs3XSA9IGlzVHJhbnNjcmlwdE1vZGU7XG4gICAgJFs4XSA9IHBhcmFtLmNvbnRlbnQ7XG4gICAgJFs5XSA9IHByb2dyZXNzTWVzc2FnZXNGb3JNZXNzYWdlO1xuICAgICRbMTBdID0gdG9vbDtcbiAgICAkWzExXSA9IHRvb2xzO1xuICAgICRbMTJdID0gdmVyYm9zZTtcbiAgICAkWzEzXSA9IHQxO1xuICB9IGVsc2Uge1xuICAgIHQxID0gJFsxM107XG4gIH1cbiAgcmV0dXJuIHQxO1xufSJdLCJtYXBwaW5ncyI6IiIsImlnbm9yZUxpc3QiOltdfQ==