import { c as _c } from "react/compiler-runtime";
import figures from 'figures';
import * as React from 'react';
import { useEffect } from 'react';
import { LOOM_CLI_COMMAND } from '../../constants/product.js';
import { Box, Text } from '../../ink.js';
import { errorMessage } from '../../utils/errors.js';
import { logError } from '../../utils/log.js';
import { validateManifest } from '../../utils/plugins/validatePlugin.js';
import { plural } from '../../utils/stringUtils.js';
type Props = {
  onComplete: (result?: string) => void;
  path?: string;
};
export function ValidatePlugin(t0) {
  const $ = _c(5);
  const {
    onComplete,
    path
  } = t0;
  let t1;
  let t2;
  if ($[0] !== onComplete || $[1] !== path) {
    t1 = () => {
      const runValidation = async function runValidation() {
        if (!path) {
          onComplete(`Usage: /plugin validate <path>\n\nValidate a plugin or marketplace manifest file or directory.\n\nExamples:\n  /plugin validate .claude-plugin/plugin.json\n  /plugin validate /path/to/plugin-directory\n  /plugin validate .\n\nWhen given a directory, automatically validates .claude-plugin/marketplace.json\nor .claude-plugin/plugin.json (prefers marketplace if both exist).\n\nOr from the command line:\n  ${LOOM_CLI_COMMAND} plugin validate <path>`);
          return;
        }
        ;
        try {
          const result = await validateManifest(path);
          let output = "";
          output = output + `Validating ${result.fileType} manifest: ${result.filePath}\n\n`;
          output;
          if (result.errors.length > 0) {
            output = output + `${figures.cross} Found ${result.errors.length} ${plural(result.errors.length, "error")}:\n\n`;
            output;
            result.errors.forEach(error_0 => {
              output = output + `  ${figures.pointer} ${error_0.path}: ${error_0.message}\n`;
              output;
            });
            output = output + "\n";
            output;
          }
          if (result.warnings.length > 0) {
            output = output + `${figures.warning} Found ${result.warnings.length} ${plural(result.warnings.length, "warning")}:\n\n`;
            output;
            result.warnings.forEach(warning => {
              output = output + `  ${figures.pointer} ${warning.path}: ${warning.message}\n`;
              output;
            });
            output = output + "\n";
            output;
          }
          if (result.success) {
            if (result.warnings.length > 0) {
              output = output + `${figures.tick} Validation passed with warnings\n`;
              output;
            } else {
              output = output + `${figures.tick} Validation passed\n`;
              output;
            }
            process.exitCode = 0;
          } else {
            output = output + `${figures.cross} Validation failed\n`;
            output;
            process.exitCode = 1;
          }
          onComplete(output);
        } catch (t3) {
          const error = t3;
          process.exitCode = 2;
          logError(error);
          onComplete(`${figures.cross} Unexpected error during validation: ${errorMessage(error)}`);
        }
      };
      runValidation();
    };
    t2 = [onComplete, path];
    $[0] = onComplete;
    $[1] = path;
    $[2] = t1;
    $[3] = t2;
  } else {
    t1 = $[2];
    t2 = $[3];
  }
  useEffect(t1, t2);
  let t3;
  if ($[4] === Symbol.for("react.memo_cache_sentinel")) {
    t3 = <Box flexDirection="column"><Text>Running validation...</Text></Box>;
    $[4] = t3;
  } else {
    t3 = $[4];
  }
  return t3;
}
//# sourceMappingURL=data:application/json;charset=utf-8;base64,eyJ2ZXJzaW9uIjozLCJuYW1lcyI6WyJmaWd1cmVzIiwiUmVhY3QiLCJ1c2VFZmZlY3QiLCJCb3giLCJUZXh0IiwiZXJyb3JNZXNzYWdlIiwibG9nRXJyb3IiLCJ2YWxpZGF0ZU1hbmlmZXN0IiwicGx1cmFsIiwiUHJvcHMiLCJvbkNvbXBsZXRlIiwicmVzdWx0IiwicGF0aCIsIlZhbGlkYXRlUGx1Z2luIiwidDAiLCIkIiwiX2MiLCJ0MSIsInQyIiwicnVuVmFsaWRhdGlvbiIsIm91dHB1dCIsImZpbGVUeXBlIiwiZmlsZVBhdGgiLCJlcnJvcnMiLCJsZW5ndGgiLCJjcm9zcyIsImZvckVhY2giLCJlcnJvcl8wIiwicG9pbnRlciIsImVycm9yIiwibWVzc2FnZSIsIndhcm5pbmdzIiwid2FybmluZyIsInN1Y2Nlc3MiLCJ0aWNrIiwicHJvY2VzcyIsImV4aXRDb2RlIiwidDMiLCJTeW1ib2wiLCJmb3IiXSwic291cmNlcyI6WyJWYWxpZGF0ZVBsdWdpbi50c3giXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IGZpZ3VyZXMgZnJvbSAnZmlndXJlcydcbmltcG9ydCAqIGFzIFJlYWN0IGZyb20gJ3JlYWN0J1xuaW1wb3J0IHsgdXNlRWZmZWN0IH0gZnJvbSAncmVhY3QnXG5pbXBvcnQgeyBMT09NX0NMSV9DT01NQU5EIH0gZnJvbSAnLi4vLi4vY29uc3RhbnRzL3Byb2R1Y3QuanMnXG5pbXBvcnQgeyBCb3gsIFRleHQgfSBmcm9tICcuLi8uLi9pbmsuanMnXG5pbXBvcnQgeyBlcnJvck1lc3NhZ2UgfSBmcm9tICcuLi8uLi91dGlscy9lcnJvcnMuanMnXG5pbXBvcnQgeyBsb2dFcnJvciB9IGZyb20gJy4uLy4uL3V0aWxzL2xvZy5qcydcbmltcG9ydCB7IHZhbGlkYXRlTWFuaWZlc3QgfSBmcm9tICcuLi8uLi91dGlscy9wbHVnaW5zL3ZhbGlkYXRlUGx1Z2luLmpzJ1xuaW1wb3J0IHsgcGx1cmFsIH0gZnJvbSAnLi4vLi4vdXRpbHMvc3RyaW5nVXRpbHMuanMnXG5cbnR5cGUgUHJvcHMgPSB7XG4gIG9uQ29tcGxldGU6IChyZXN1bHQ/OiBzdHJpbmcpID0+IHZvaWRcbiAgcGF0aD86IHN0cmluZ1xufVxuXG5leHBvcnQgZnVuY3Rpb24gVmFsaWRhdGVQbHVnaW4oeyBvbkNvbXBsZXRlLCBwYXRoIH06IFByb3BzKTogUmVhY3QuUmVhY3ROb2RlIHtcbiAgdXNlRWZmZWN0KCgpID0+IHtcbiAgICBhc3luYyBmdW5jdGlvbiBydW5WYWxpZGF0aW9uKCkge1xuICAgICAgLy8gSWYgbm8gcGF0aCBwcm92aWRlZCwgc2hvdyB1c2FnZVxuICAgICAgaWYgKCFwYXRoKSB7XG4gICAgICAgIG9uQ29tcGxldGUoXG4gICAgICAgICAgJ1VzYWdlOiAvcGx1Z2luIHZhbGlkYXRlIDxwYXRoPlxcblxcbicgK1xuICAgICAgICAgICAgJ1ZhbGlkYXRlIGEgcGx1Z2luIG9yIG1hcmtldHBsYWNlIG1hbmlmZXN0IGZpbGUgb3IgZGlyZWN0b3J5LlxcblxcbicgK1xuICAgICAgICAgICAgJ0V4YW1wbGVzOlxcbicgK1xuICAgICAgICAgICAgJyAgL3BsdWdpbiB2YWxpZGF0ZSAuY2xhdWRlLXBsdWdpbi9wbHVnaW4uanNvblxcbicgK1xuICAgICAgICAgICAgJyAgL3BsdWdpbiB2YWxpZGF0ZSAvcGF0aC90by9wbHVnaW4tZGlyZWN0b3J5XFxuJyArXG4gICAgICAgICAgICAnICAvcGx1Z2luIHZhbGlkYXRlIC5cXG5cXG4nICtcbiAgICAgICAgICAgICdXaGVuIGdpdmVuIGEgZGlyZWN0b3J5LCBhdXRvbWF0aWNhbGx5IHZhbGlkYXRlcyAuY2xhdWRlLXBsdWdpbi9tYXJrZXRwbGFjZS5qc29uXFxuJyArXG4gICAgICAgICAgICAnb3IgLmNsYXVkZS1wbHVnaW4vcGx1Z2luLmpzb24gKHByZWZlcnMgbWFya2V0cGxhY2UgaWYgYm90aCBleGlzdCkuXFxuXFxuJyArXG4gICAgICAgICAgICAnT3IgZnJvbSB0aGUgY29tbWFuZCBsaW5lOlxcbicgK1xuICAgICAgICAgICAgJyAgJHtMT09NX0NMSV9DT01NQU5EfSBwbHVnaW4gdmFsaWRhdGUgPHBhdGg+JyxcbiAgICAgICAgKVxuICAgICAgICByZXR1cm5cbiAgICAgIH1cblxuICAgICAgdHJ5IHtcbiAgICAgICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgdmFsaWRhdGVNYW5pZmVzdChwYXRoKVxuXG4gICAgICAgIGxldCBvdXRwdXQgPSAnJ1xuXG4gICAgICAgIC8vIEFkZCBoZWFkZXJcbiAgICAgICAgb3V0cHV0ICs9IGBWYWxpZGF0aW5nICR7cmVzdWx0LmZpbGVUeXBlfSBtYW5pZmVzdDogJHtyZXN1bHQuZmlsZVBhdGh9XFxuXFxuYFxuXG4gICAgICAgIC8vIFNob3cgZXJyb3JzXG4gICAgICAgIGlmIChyZXN1bHQuZXJyb3JzLmxlbmd0aCA+IDApIHtcbiAgICAgICAgICBvdXRwdXQgKz0gYCR7ZmlndXJlcy5jcm9zc30gRm91bmQgJHtyZXN1bHQuZXJyb3JzLmxlbmd0aH0gJHtwbHVyYWwocmVzdWx0LmVycm9ycy5sZW5ndGgsICdlcnJvcicpfTpcXG5cXG5gXG5cbiAgICAgICAgICByZXN1bHQuZXJyb3JzLmZvckVhY2goZXJyb3IgPT4ge1xuICAgICAgICAgICAgb3V0cHV0ICs9IGAgICR7ZmlndXJlcy5wb2ludGVyfSAke2Vycm9yLnBhdGh9OiAke2Vycm9yLm1lc3NhZ2V9XFxuYFxuICAgICAgICAgIH0pXG5cbiAgICAgICAgICBvdXRwdXQgKz0gJ1xcbidcbiAgICAgICAgfVxuXG4gICAgICAgIC8vIFNob3cgd2FybmluZ3NcbiAgICAgICAgaWYgKHJlc3VsdC53YXJuaW5ncy5sZW5ndGggPiAwKSB7XG4gICAgICAgICAgb3V0cHV0ICs9IGAke2ZpZ3VyZXMud2FybmluZ30gRm91bmQgJHtyZXN1bHQud2FybmluZ3MubGVuZ3RofSAke3BsdXJhbChyZXN1bHQud2FybmluZ3MubGVuZ3RoLCAnd2FybmluZycpfTpcXG5cXG5gXG5cbiAgICAgICAgICByZXN1bHQud2FybmluZ3MuZm9yRWFjaCh3YXJuaW5nID0+IHtcbiAgICAgICAgICAgIG91dHB1dCArPSBgICAke2ZpZ3VyZXMucG9pbnRlcn0gJHt3YXJuaW5nLnBhdGh9OiAke3dhcm5pbmcubWVzc2FnZX1cXG5gXG4gICAgICAgICAgfSlcblxuICAgICAgICAgIG91dHB1dCArPSAnXFxuJ1xuICAgICAgICB9XG5cbiAgICAgICAgLy8gU2hvdyBzdWNjZXNzIG9yIGZhaWx1cmVcbiAgICAgICAgaWYgKHJlc3VsdC5zdWNjZXNzKSB7XG4gICAgICAgICAgaWYgKHJlc3VsdC53YXJuaW5ncy5sZW5ndGggPiAwKSB7XG4gICAgICAgICAgICBvdXRwdXQgKz0gYCR7ZmlndXJlcy50aWNrfSBWYWxpZGF0aW9uIHBhc3NlZCB3aXRoIHdhcm5pbmdzXFxuYFxuICAgICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgICBvdXRwdXQgKz0gYCR7ZmlndXJlcy50aWNrfSBWYWxpZGF0aW9uIHBhc3NlZFxcbmBcbiAgICAgICAgICB9XG5cbiAgICAgICAgICAvLyBFeGl0IHdpdGggY29kZSAwIChzdWNjZXNzKVxuICAgICAgICAgIHByb2Nlc3MuZXhpdENvZGUgPSAwXG4gICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgb3V0cHV0ICs9IGAke2ZpZ3VyZXMuY3Jvc3N9IFZhbGlkYXRpb24gZmFpbGVkXFxuYFxuXG4gICAgICAgICAgLy8gRXhpdCB3aXRoIGNvZGUgMSAodmFsaWRhdGlvbiBmYWlsdXJlKVxuICAgICAgICAgIHByb2Nlc3MuZXhpdENvZGUgPSAxXG4gICAgICAgIH1cblxuICAgICAgICBvbkNvbXBsZXRlKG91dHB1dClcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICAgIC8vIEV4aXQgd2l0aCBjb2RlIDIgKHVuZXhwZWN0ZWQgZXJyb3IpXG4gICAgICAgIHByb2Nlc3MuZXhpdENvZGUgPSAyXG5cbiAgICAgICAgbG9nRXJyb3IoZXJyb3IpXG5cbiAgICAgICAgb25Db21wbGV0ZShcbiAgICAgICAgICBgJHtmaWd1cmVzLmNyb3NzfSBVbmV4cGVjdGVkIGVycm9yIGR1cmluZyB2YWxpZGF0aW9uOiAke2Vycm9yTWVzc2FnZShlcnJvcil9YCxcbiAgICAgICAgKVxuICAgICAgfVxuICAgIH1cblxuICAgIHZvaWQgcnVuVmFsaWRhdGlvbigpXG4gIH0sIFtvbkNvbXBsZXRlLCBwYXRoXSlcblxuICByZXR1cm4gKFxuICAgIDxCb3ggZmxleERpcmVjdGlvbj1cImNvbHVtblwiPlxuICAgICAgPFRleHQ+UnVubmluZyB2YWxpZGF0aW9uLi4uPC9UZXh0PlxuICAgIDwvQm94PlxuICApXG59XG4iXSwibWFwcGluZ3MiOiI7QUFBQSxPQUFPQSxPQUFPLE1BQU0sU0FBUztBQUM3QixPQUFPLEtBQUtDLEtBQUssTUFBTSxPQUFPO0FBQzlCLFNBQVNDLFNBQVMsUUFBUSxPQUFPO0FBQ2pDLFNBQVNDLEdBQUcsRUFBRUMsSUFBSSxRQUFRLGNBQWM7QUFDeEMsU0FBU0MsWUFBWSxRQUFRLHVCQUF1QjtBQUNwRCxTQUFTQyxRQUFRLFFBQVEsb0JBQW9CO0FBQzdDLFNBQVNDLGdCQUFnQixRQUFRLHVDQUF1QztBQUN4RSxTQUFTQyxNQUFNLFFBQVEsNEJBQTRCO0FBRW5ELEtBQUtDLEtBQUssR0FBRztFQUNYQyxVQUFVLEVBQUUsQ0FBQ0MsTUFBZSxDQUFSLEVBQUUsTUFBTSxFQUFFLEdBQUcsSUFBSTtFQUNyQ0MsSUFBSSxDQUFDLEVBQUUsTUFBTTtBQUNmLENBQUM7QUFFRCxPQUFPLFNBQUFDLGVBQUFDLEVBQUE7RUFBQSxNQUFBQyxDQUFBLEdBQUFDLEVBQUE7RUFBd0I7SUFBQU4sVUFBQTtJQUFBRTtFQUFBLElBQUFFLEVBQTJCO0VBQUEsSUFBQUcsRUFBQTtFQUFBLElBQUFDLEVBQUE7RUFBQSxJQUFBSCxDQUFBLFFBQUFMLFVBQUEsSUFBQUssQ0FBQSxRQUFBSCxJQUFBO0lBQzlDSyxFQUFBLEdBQUFBLENBQUE7TUFDUixNQUFBRSxhQUFBLGtCQUFBQSxjQUFBO1FBRUUsSUFBSSxDQUFDUCxJQUFJO1VBQ1BGLFVBQVUsQ0FDUixxYkFVRixDQUFDO1VBQUE7UUFBQTtRQUVGO1FBRUQ7VUFDRSxNQUFBQyxNQUFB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