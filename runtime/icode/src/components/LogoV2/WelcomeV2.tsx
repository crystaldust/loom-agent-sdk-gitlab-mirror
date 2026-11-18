import React from 'react';
import { LOOM_PRODUCT_NAME } from '../../constants/product.js';
import { Box, Text } from 'src/ink.js';

/**
 * Loom 启动欢迎信息。
 *
 * 原版 (claude code WelcomeV2) 含 Clawd ASCII art 多主题适配；
 * Loom 改造为纯文字 "Welcome to Loom v<version>"，避免在终端打出他人品牌。
 *
 * 历史变更：rebrand 战役早期把 "Welcome to Loom" 文案改成了 "Welcome to Loom"，
 * 但 Clawd 像素画 (`█████████` 等行) 仍在；本次随单可执行私有化分发一起清掉。
 */
export function WelcomeV2() {
  return (
    <Box>
      <Text color="claude">Welcome to {LOOM_PRODUCT_NAME}</Text>
      <Text dimColor={true}> v{MACRO.VERSION}</Text>
    </Box>
  );
}
