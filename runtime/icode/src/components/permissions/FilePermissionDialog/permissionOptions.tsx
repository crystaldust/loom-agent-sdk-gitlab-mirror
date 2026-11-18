import { basename, join, sep } from 'path';
import React, { type ReactNode } from 'react';
import { getOriginalCwd } from '../../../bootstrap/state.js';
import { LOOM_PRODUCT_NAME } from '../../../constants/product.js';
import { Text } from '../../../ink.js';
import { getShortcutDisplay } from '../../../keybindings/shortcutFormat.js';
import type { ToolPermissionContext } from '../../../Tool.js';
import { expandPath, getDirectoryForPath } from '../../../utils/path.js';
import { getClaudeConfigHomeDir } from '../../../utils/envUtils.js';
import { getProjectConfigDirname } from '../../../utils/projectConfigDirname.js';
import { normalizeCaseForComparison, pathInAllowedWorkingPath } from '../../../utils/permissions/filesystem.js';
import type { OptionWithDescription } from '../../CustomSelect/select.js';
/**
 * Check if a path is within the active project config folder.
 * This determines whether to show the config-folder permission option.
 */
export function isInClaudeFolder(filePath: string): boolean {
  const absolutePath = expandPath(filePath);
  const projectDirname = getProjectConfigDirname() === '.loom' ? '.loom' : '.loom';
  const claudeFolderPath = expandPath(join(getOriginalCwd(), projectDirname));

  // Check if the path is within the project's config folder
  const normalizedAbsolutePath = normalizeCaseForComparison(absolutePath);
  const normalizedClaudeFolderPath = normalizeCaseForComparison(claudeFolderPath);

  // Path must be inside the config folder, not merely share its prefix.
  return normalizedAbsolutePath.startsWith(normalizedClaudeFolderPath + sep.toLowerCase()) ||
  // Also match case where sep is / on posix systems
  normalizedAbsolutePath.startsWith(normalizedClaudeFolderPath + '/');
}

/**
 * Check if a path is within the active user config folder.
 * This determines whether to show the config-folder permission option
 * for files in the user's home directory.
 */
export function isInGlobalClaudeFolder(filePath: string): boolean {
  const absolutePath = expandPath(filePath);
  const globalClaudeFolderPath = getClaudeConfigHomeDir();
  const normalizedAbsolutePath = normalizeCaseForComparison(absolutePath);
  const normalizedGlobalClaudeFolderPath = normalizeCaseForComparison(globalClaudeFolderPath);
  return normalizedAbsolutePath.startsWith(normalizedGlobalClaudeFolderPath + sep.toLowerCase()) || normalizedAbsolutePath.startsWith(normalizedGlobalClaudeFolderPath + '/');
}
export type PermissionOption = {
  type: 'accept-once';
} | {
  type: 'accept-session';
  scope?: 'claude-folder' | 'global-claude-folder';
} | {
  type: 'reject';
};
export type PermissionOptionWithLabel = OptionWithDescription<string> & {
  option: PermissionOption;
};
export type FileOperationType = 'read' | 'write' | 'create';
export function getFilePermissionOptions({
  filePath,
  toolPermissionContext,
  operationType = 'write',
  onRejectFeedbackChange,
  onAcceptFeedbackChange,
  yesInputMode = false,
  noInputMode = false
}: {
  filePath: string;
  toolPermissionContext: ToolPermissionContext;
  operationType?: FileOperationType;
  onRejectFeedbackChange?: (value: string) => void;
  onAcceptFeedbackChange?: (value: string) => void;
  yesInputMode?: boolean;
  noInputMode?: boolean;
}): PermissionOptionWithLabel[] {
  const options: PermissionOptionWithLabel[] = [];
  const modeCycleShortcut = getShortcutDisplay('chat:cycleMode', 'Chat', 'shift+tab');

  // When in input mode, show input field
  if (yesInputMode && onAcceptFeedbackChange) {
    options.push({
      type: 'input',
      label: 'Yes',
      value: 'yes',
      placeholder: `and tell ${LOOM_PRODUCT_NAME} what to do next`,
      onChange: onAcceptFeedbackChange,
      allowEmptySubmitToCancel: true,
      option: {
        type: 'accept-once'
      }
    });
  } else {
    options.push({
      label: 'Yes',
      value: 'yes',
      option: {
        type: 'accept-once'
      }
    });
  }
  const inAllowedPath = pathInAllowedWorkingPath(filePath, toolPermissionContext);

  // Check if this is a config-folder path (project or global)
  const inClaudeFolder = isInClaudeFolder(filePath);
  const inGlobalClaudeFolder = isInGlobalClaudeFolder(filePath);

  // Option 2: For config folders, show a scoped option instead of the generic one
  // Note: Session-level options are always shown since they only affect in-memory state,
  // not persisted settings. The allowManagedPermissionRulesOnly setting only restricts
  // persisted permission rules.
  if ((inClaudeFolder || inGlobalClaudeFolder) && operationType !== 'read') {
    options.push({
      label: `Yes, and allow ${LOOM_PRODUCT_NAME} to edit its own settings for this session`,
      value: 'yes-claude-folder',
      option: {
        type: 'accept-session',
        scope: inGlobalClaudeFolder ? 'global-claude-folder' : 'claude-folder'
      }
    });
  } else {
    // Option 2: Allow all changes/reads during session
    let sessionLabel: ReactNode;
    if (inAllowedPath) {
      // Inside working directory
      if (operationType === 'read') {
        sessionLabel = 'Yes, during this session';
      } else {
        sessionLabel = <Text>
            Yes, allow all edits during this session{' '}
            <Text bold>({modeCycleShortcut})</Text>
          </Text>;
      }
    } else {
      // Outside working directory - include directory name
      const dirPath = getDirectoryForPath(filePath);
      const dirName = basename(dirPath) || 'this directory';
      if (operationType === 'read') {
        sessionLabel = <Text>
            Yes, allow reading from <Text bold>{dirName}/</Text> during this
            session
          </Text>;
      } else {
        sessionLabel = <Text>
            Yes, allow all edits in <Text bold>{dirName}/</Text> during this
            session <Text bold>({modeCycleShortcut})</Text>
          </Text>;
      }
    }
    options.push({
      label: sessionLabel,
      value: 'yes-session',
      option: {
        type: 'accept-session'
      }
    });
  }

  // When in input mode, show input field for reject
  if (noInputMode && onRejectFeedbackChange) {
    options.push({
      type: 'input',
      label: 'No',
      value: 'no',
      placeholder: `and tell ${LOOM_PRODUCT_NAME} what to do differently`,
      onChange: onRejectFeedbackChange,
      allowEmptySubmitToCancel: true,
      option: {
        type: 'reject'
      }
    });
  } else {
    // Not in input mode - simple option
    options.push({
      label: 'No',
      value: 'no',
      option: {
        type: 'reject'
      }
    });
  }
  return options;
}
//# sourceMappingURL=data:application/json;charset=utf-8;base64,eyJ2ZXJzaW9uIjozLCJuYW1lcyI6W10sInNvdXJjZXMiOlsicGVybWlzc2lvbk9wdGlvbnMudHN4Il0sInNvdXJjZXNDb250ZW50IjpbImltcG9ydCB7IGJhc2VuYW1lLCBqb2luLCBzZXAgfSBmcm9tICdwYXRoJztcbmltcG9ydCBSZWFjdCwgeyB0eXBlIFJlYWN0Tm9kZSB9IGZyb20gJ3JlYWN0JztcbmltcG9ydCB7IGdldE9yaWdpbmFsQ3dkIH0gZnJvbSAnLi4vLi4vLi4vYm9vdHN0cmFwL3N0YXRlLmpzJztcbmltcG9ydCB7IExPT01fUFJPRFVDVF9OQU1FIH0gZnJvbSAnLi4vLi4vLi4vY29uc3RhbnRzL3Byb2R1Y3QuanMnO1xuaW1wb3J0IHsgVGV4dCB9IGZyb20gJy4uLy4uLy4uL2luay5qcyc7XG5pbXBvcnQgeyBnZXRTaG9ydGN1dERpc3BsYXkgfSBmcm9tICcuLi8uLi8uLi9rZXliaW5kaW5ncy9zaG9ydGN1dEZvcm1hdC5qcyc7XG5pbXBvcnQgdHlwZSB7IFRvb2xQZXJtaXNzaW9uQ29udGV4dCB9IGZyb20gJy4uLy4uLy4uL1Rvb2wuanMnO1xuaW1wb3J0IHsgZXhwYW5kUGF0aCwgZ2V0RGlyZWN0b3J5Rm9yUGF0aCB9IGZyb20gJy4uLy4uLy4uL3V0aWxzL3BhdGguanMnO1xuaW1wb3J0IHsgZ2V0Q2xhdWRlQ29uZmlnSG9tZURpciB9IGZyb20gJy4uLy4uLy4uL3V0aWxzL2VudlV0aWxzLmpzJztcbmltcG9ydCB7IGdldFByb2plY3RDb25maWdEaXJuYW1lIH0gZnJvbSAnLi4vLi4vLi4vdXRpbHMvcHJvamVjdENvbmZpZ0Rpcm5hbWUuanMnO1xuaW1wb3J0IHsgbm9ybWFsaXplQ2FzZUZvckNvbXBhcmlzb24sIHBhdGhJbkFsbG93ZWRXb3JraW5nUGF0aCB9IGZyb20gJy4uLy4uLy4uL3V0aWxzL3Blcm1pc3Npb25zL2ZpbGVzeXN0ZW0uanMnO1xuaW1wb3J0IHR5cGUgeyBPcHRpb25XaXRoRGVzY3JpcHRpb24gfSBmcm9tICcuLi8uLi9DdXN0b21TZWxlY3Qvc2VsZWN0LmpzJztcbi8qKlxuICogQ2hlY2sgaWYgYSBwYXRoIGlzIHdpdGhpbiB0aGUgYWN0aXZlIHByb2plY3QgY29uZmlnIGZvbGRlci5cbiAqIFRoaXMgZGV0ZXJtaW5lcyB3aGV0aGVyIHRvIHNob3cgdGhlIGNvbmZpZy1mb2xkZXIgcGVybWlzc2lvbiBvcHRpb24uXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBpc0luQ2xhdWRlRm9sZGVyKGZpbGVQYXRoOiBzdHJpbmcpOiBib29sZWFuIHtcbiAgY29uc3QgYWJzb2x1dGVQYXRoID0gZXhwYW5kUGF0aChmaWxlUGF0aCk7XG4gIGNvbnN0IHByb2plY3REaXJuYW1lID0gZ2V0UHJvamVjdENvbmZpZ0Rpcm5hbWUoKSA9PT0gJy5sb29tJyA/ICcubG9vbScgOiAnLmNsYXVkZSc7XG4gIGNvbnN0IGNsYXVkZUZvbGRlclBhdGggPSBleHBhbmRQYXRoKGpvaW4oZ2V0T3JpZ2luYWxDd2QoKSwgcHJvamVjdERpcm5hbWUpKTtcblxuICAvLyBDaGVjayBpZiB0aGUgcGF0aCBpcyB3aXRoaW4gdGhlIHByb2plY3QncyBjb25maWcgZm9sZGVyXG4gIGNvbnN0IG5vcm1hbGl6ZWRBYnNvbHV0ZVBhdGggPSBub3JtYWxpemVDYXNlRm9yQ29tcGFyaXNvbihhYnNvbHV0ZVBhdGgpO1xuICBjb25zdCBub3JtYWxpemVkQ2xhdWRlRm9sZGVyUGF0aCA9IG5vcm1hbGl6ZUNhc2VGb3JDb21wYXJpc29uKGNsYXVkZUZvbGRlclBhdGgpO1xuXG4gIC8vIFBhdGggbXVzdCBiZSBpbnNpZGUgdGhlIGNvbmZpZyBmb2xkZXIsIG5vdCBtZXJlbHkgc2hhcmUgaXRzIHByZWZpeC5cbiAgcmV0dXJuIG5vcm1hbGl6ZWRBYnNvbHV0ZVBhdGguc3RhcnRzV2l0aChub3JtYWxpemVkQ2xhdWRlRm9sZGVyUGF0aCArIHNlcC50b0xvd2VyQ2FzZSgpKSB8fFxuICAvLyBBbHNvIG1hdGNoIGNhc2Ugd2hlcmUgc2VwIGlzIC8gb24gcG9zaXggc3lzdGVtc1xuICBub3JtYWxpemVkQWJzb2x1dGVQYXRoLnN0YXJ0c1dpdGgobm9ybWFsaXplZENsYXVkZUZvbGRlclBhdGggKyAnLycpO1xufVxuXG4vKipcbiAqIENoZWNrIGlmIGEgcGF0aCBpcyB3aXRoaW4gdGhlIGFjdGl2ZSB1c2VyIGNvbmZpZyBmb2xkZXIuXG4gKiBUaGlzIGRldGVybWluZXMgd2hldGhlciB0byBzaG93IHRoZSBjb25maWctZm9sZGVyIHBlcm1pc3Npb24gb3B0aW9uXG4gKiBmb3IgZmlsZXMgaW4gdGhlIHVzZXIncyBob21lIGRpcmVjdG9yeS5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGlzSW5HbG9iYWxDbGF1ZGVGb2xkZXIoZmlsZVBhdGg6IHN0cmluZyk6IGJvb2xlYW4ge1xuICBjb25zdCBhYnNvbHV0ZVBhdGggPSBleHBhbmRQYXRoKGZpbGVQYXRoKTtcbiAgY29uc3QgZ2xvYmFsQ2xhdWRlRm9sZGVyUGF0aCA9IGdldENsYXVkZUNvbmZpZ0hvbWVEaXIoKTtcbiAgY29uc3Qgbm9ybWFsaXplZEFic29sdXRlUGF0aCA9IG5vcm1hbGl6ZUNhc2VGb3JDb21wYXJpc29uKGFic29sdXRlUGF0aCk7XG4gIGNvbnN0IG5vcm1hbGl6ZWRHbG9iYWxDbGF1ZGVGb2xkZXJQYXRoID0gbm9ybWFsaXplQ2FzZUZvckNvbXBhcmlzb24oZ2xvYmFsQ2xhdWRlRm9sZGVyUGF0aCk7XG4gIHJldHVybiBub3JtYWxpemVkQWJzb2x1dGVQYXRoLnN0YXJ0c1dpdGgobm9ybWFsaXplZEdsb2JhbENsYXVkZUZvbGRlclBhdGggKyBzZXAudG9Mb3dlckNhc2UoKSkgfHwgbm9ybWFsaXplZEFic29sdXRlUGF0aC5zdGFydHNXaXRoKG5vcm1hbGl6ZWRHbG9iYWxDbGF1ZGVGb2xkZXJQYXRoICsgJy8nKTtcbn1cbmV4cG9ydCB0eXBlIFBlcm1pc3Npb25PcHRpb24gPSB7XG4gIHR5cGU6ICdhY2NlcHQtb25jZSc7XG59IHwge1xuICB0eXBlOiAnYWNjZXB0LXNlc3Npb24nO1xuICBzY29wZT86ICdjbGF1ZGUtZm9sZGVyJyB8ICdnbG9iYWwtY2xhdWRlLWZvbGRlcic7XG59IHwge1xuICB0eXBlOiAncmVqZWN0Jztcbn07XG5leHBvcnQgdHlwZSBQZXJtaXNzaW9uT3B0aW9uV2l0aExhYmVsID0gT3B0aW9uV2l0aERlc2NyaXB0aW9uPHN0cmluZz4gJiB7XG4gIG9wdGlvbjogUGVybWlzc2lvbk9wdGlvbjtcbn07XG5leHBvcnQgdHlwZSBGaWxlT3BlcmF0aW9uVHlwZSA9ICdyZWFkJyB8ICd3cml0ZScgfCAnY3JlYXRlJztcbmV4cG9ydCBmdW5jdGlvbiBnZXRGaWxlUGVybWlzc2lvbk9wdGlvbnMoe1xuICBmaWxlUGF0aCxcbiAgdG9vbFBlcm1pc3Npb25Db250ZXh0LFxuICBvcGVyYXRpb25UeXBlID0gJ3dyaXRlJyxcbiAgb25SZWplY3RGZWVkYmFja0NoYW5nZSxcbiAgb25BY2NlcHRGZWVkYmFja0NoYW5nZSxcbiAgeWVzSW5wdXRNb2RlID0gZmFsc2UsXG4gIG5vSW5wdXRNb2RlID0gZmFsc2Vcbn06IHtcbiAgZmlsZVBhdGg6IHN0cmluZztcbiAgdG9vbFBlcm1pc3Npb25Db250ZXh0OiBUb29sUGVybWlzc2lvbkNvbnRleHQ7XG4gIG9wZXJhdGlvblR5cGU/OiBGaWxlT3BlcmF0aW9uVHlwZTtcbiAgb25SZWplY3RGZWVkYmFja0NoYW5nZT86ICh2YWx1ZTogc3RyaW5nKSA9PiB2b2lkO1xuICBvbkFjY2VwdEZlZWRiYWNrQ2hhbmdlPzogKHZhbHVlOiBzdHJpbmcpID0+IHZvaWQ7XG4gIHllc0lucHV0TW9kZT86IGJvb2xlYW47XG4gIG5vSW5wdXRNb2RlPzogYm9vbGVhbjtcbn0pOiBQZXJtaXNzaW9uT3B0aW9uV2l0aExhYmVsW10ge1xuICBjb25zdCBvcHRpb25zOiBQZXJtaXNzaW9uT3B0aW9uV2l0aExhYmVsW10gPSBbXTtcbiAgY29uc3QgbW9kZUN5Y2xlU2hvcnRjdXQgPSBnZXRTaG9ydGN1dERpc3BsYXkoJ2NoYXQ6Y3ljbGVNb2RlJywgJ0NoYXQnLCAnc2hpZnQrdGFiJyk7XG5cbiAgLy8gV2hlbiBpbiBpbnB1dCBtb2RlLCBzaG93IGlucHV0IGZpZWxkXG4gIGlmICh5ZXNJbnB1dE1vZGUgJiYgb25BY2NlcHRGZWVkYmFja0NoYW5nZSkge1xuICAgIG9wdGlvbnMucHVzaCh7XG4gICAgICB0eXBlOiAnaW5wdXQnLFxuICAgICAgbGFiZWw6ICdZZXMnLFxuICAgICAgdmFsdWU6ICd5ZXMnLFxuICAgICAgcGxhY2Vob2xkZXI6IGBhbmQgdGVsbCAke0xPT01fUFJPRFVDVF9OQU1FfSB3aGF0IHRvIGRvIG5leHRgLFxuICAgICAgb25DaGFuZ2U6IG9uQWNjZXB0RmVlZGJhY2tDaGFuZ2UsXG4gICAgICBhbGxvd0VtcHR5U3VibWl0VG9DYW5jZWw6IHRydWUsXG4gICAgICBvcHRpb246IHtcbiAgICAgICAgdHlwZTogJ2FjY2VwdC1vbmNlJ1xuICAgICAgfVxuICAgIH0pO1xuICB9IGVsc2Uge1xuICAgIG9wdGlvbnMucHVzaCh7XG4gICAgICBsYWJlbDogJ1llcycsXG4gICAgICB2YWx1ZTogJ3llcycsXG4gICAgICBvcHRpb246IHtcbiAgICAgICAgdHlwZTogJ2FjY2VwdC1vbmNlJ1xuICAgICAgfVxuICAgIH0pO1xuICB9XG4gIGNvbnN0IGluQWxsb3dlZFBhdGggPSBwYXRoSW5BbGxvd2VkV29ya2luZ1BhdGgoZmlsZVBhdGgsIHRvb2xQZXJtaXNzaW9uQ29udGV4dCk7XG5cbiAgLy8gQ2hlY2sgaWYgdGhpcyBpcyBhIGNvbmZpZy1mb2xkZXIgcGF0aCAocHJvamVjdCBvciBnbG9iYWwpXG4gIGNvbnN0IGluQ2xhdWRlRm9sZGVyID0gaXNJbkNsYXVkZUZvbGRlcihmaWxlUGF0aCk7XG4gIGNvbnN0IGluR2xvYmFsQ2xhdWRlRm9sZGVyID0gaXNJbkdsb2JhbENsYXVkZUZvbGRlcihmaWxlUGF0aCk7XG5cbiAgLy8gT3B0aW9uIDI6IEZvciBjb25maWcgZm9sZGVycywgc2hvdyBhIHNjb3BlZCBvcHRpb24gaW5zdGVhZCBvZiB0aGUgZ2VuZXJpYyBvbmVcbiAgLy8gTm90ZTogU2Vzc2lvbi1sZXZlbCBvcHRpb25zIGFyZSBhbHdheXMgc2hvd24gc2luY2UgdGhleSBvbmx5IGFmZmVjdCBpbi1tZW1vcnkgc3RhdGUsXG4gIC8vIG5vdCBwZXJzaXN0ZWQgc2V0dGluZ3MuIFRoZSBhbGxvd01hbmFnZWRQZXJtaXNzaW9uUnVsZXNPbmx5IHNldHRpbmcgb25seSByZXN0cmljdHNcbiAgLy8gcGVyc2lzdGVkIHBlcm1pc3Npb24gcnVsZXMuXG4gIGlmICgoaW5DbGF1ZGVGb2xkZXIgfHwgaW5HbG9iYWxDbGF1ZGVGb2xkZXIpICYmIG9wZXJhdGlvblR5cGUgIT09ICdyZWFkJykge1xuICAgIG9wdGlvbnMucHVzaCh7XG4gICAgICBsYWJlbDogYFllcywgYW5kIGFsbG93ICR7TE9PTV9QUk9EVUNUX05BTUV9IHRvIGVkaXQgaXRzIG93biBzZXR0aW5ncyBmb3IgdGhpcyBzZXNzaW9uYCxcbiAgICAgIHZhbHVlOiAneWVzLWNsYXVkZS1mb2xkZXInLFxuICAgICAgb3B0aW9uOiB7XG4gICAgICAgIHR5cGU6ICdhY2NlcHQtc2Vzc2lvbicsXG4gICAgICAgIHNjb3BlOiBpbkdsb2JhbENsYXVkZUZvbGRlciA/ICdnbG9iYWwtY2xhdWRlLWZvbGRlcicgOiAnY2xhdWRlLWZvbGRlcidcbiAgICAgIH1cbiAgICB9KTtcbiAgfSBlbHNlIHtcbiAgICAvLyBPcHRpb24gMjogQWxsb3cgYWxsIGNoYW5nZXMvcmVhZHMgZHVyaW5nIHNlc3Npb25cbiAgICBsZXQgc2Vzc2lvbkxhYmVsOiBSZWFjdE5vZGU7XG4gICAgaWYgKGluQWxsb3dlZFBhdGgpIHtcbiAgICAgIC8vIEluc2lkZSB3b3JraW5nIGRpcmVjdG9yeVxuICAgICAgaWYgKG9wZXJhdGlvblR5cGUgPT09ICdyZWFkJykge1xuICAgICAgICBzZXNzaW9uTGFiZWwgPSAnWWVzLCBkdXJpbmcgdGhpcyBzZXNzaW9uJztcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIHNlc3Npb25MYWJlbCA9IDxUZXh0PlxuICAgICAgICAgICAgWWVzLCBhbGxvdyBhbGwgZWRpdHMgZHVyaW5nIHRoaXMgc2Vzc2lvbnsnICd9XG4gICAgICAgICAgICA8VGV4dCBib2xkPih7bW9kZUN5Y2xlU2hvcnRjdXR9KTwvVGV4dD5cbiAgICAgICAgICA8L1RleHQ+O1xuICAgICAgfVxuICAgIH0gZWxzZSB7XG4gICAgICAvLyBPdXRzaWRlIHdvcmtpbmcgZGlyZWN0b3J5IC0gaW5jbHVkZSBkaXJlY3RvcnkgbmFtZVxuICAgICAgY29uc3QgZGlyUGF0aCA9IGdldERpcmVjdG9yeUZvclBhdGgoZmlsZVBhdGgpO1xuICAgICAgY29uc3QgZGlyTmFtZSA9IGJhc2VuYW1lKGRpclBhdGgpIHx8ICd0aGlzIGRpcmVjdG9yeSc7XG4gICAgICBpZiAob3BlcmF0aW9uVHlwZSA9PT0gJ3JlYWQnKSB7XG4gICAgICAgIHNlc3Npb25MYWJlbCA9IDxUZXh0PlxuICAgICAgICAgICAgWWVzLCBhbGxvdyByZWFkaW5nIGZyb20gPFRleHQgYm9sZD57ZGlyTmFtZX0vPC9UZXh0PiBkdXJpbmcgdGhpc1xuICAgICAgICAgICAgc2Vzc2lvblxuICAgICAgICAgIDwvVGV4dD47XG4gICAgICB9IGVsc2Uge1xuICAgICAgICBzZXNzaW9uTGFiZWwgPSA8VGV4dD5cbiAgICAgICAgICAgIFllcywgYWxsb3cgYWxsIGVkaXRzIGluIDxUZXh0IGJvbGQ+e2Rpck5hbWV9LzwvVGV4dD4gZHVyaW5nIHRoaXNcbiAgICAgICAgICAgIHNlc3Npb24gPFRleHQgYm9sZD4oe21vZGVDeWNsZVNob3J0Y3V0fSk8L1RleHQ+XG4gICAgICAgICAgPC9UZXh0PjtcbiAgICAgIH1cbiAgICB9XG4gICAgb3B0aW9ucy5wdXNoKHtcbiAgICAgIGxhYmVsOiBzZXNzaW9uTGFiZWwsXG4gICAgICB2YWx1ZTogJ3llcy1zZXNzaW9uJyxcbiAgICAgIG9wdGlvbjoge1xuICAgICAgICB0eXBlOiAnYWNjZXB0LXNlc3Npb24nXG4gICAgICB9XG4gICAgfSk7XG4gIH1cblxuICAvLyBXaGVuIGluIGlucHV0IG1vZGUsIHNob3cgaW5wdXQgZmllbGQgZm9yIHJlamVjdFxuICBpZiAobm9JbnB1dE1vZGUgJiYgb25SZWplY3RGZWVkYmFja0NoYW5nZSkge1xuICAgIG9wdGlvbnMucHVzaCh7XG4gICAgICB0eXBlOiAnaW5wdXQnLFxuICAgICAgbGFiZWw6ICdObycsXG4gICAgICB2YWx1ZTogJ25vJyxcbiAgICAgIHBsYWNlaG9sZGVyOiBgYW5kIHRlbGwgJHtMT09NX1BST0RVQ1RfTkFNRX0gd2hhdCB0byBkbyBkaWZmZXJlbnRseWAsXG4gICAgICBvbkNoYW5nZTogb25SZWplY3RGZWVkYmFja0NoYW5nZSxcbiAgICAgIGFsbG93RW1wdHlTdWJtaXRUb0NhbmNlbDogdHJ1ZSxcbiAgICAgIG9wdGlvbjoge1xuICAgICAgICB0eXBlOiAncmVqZWN0J1xuICAgICAgfVxuICAgIH0pO1xuICB9IGVsc2Uge1xuICAgIC8vIE5vdCBpbiBpbnB1dCBtb2RlIC0gc2ltcGxlIG9wdGlvblxuICAgIG9wdGlvbnMucHVzaCh7XG4gICAgICBsYWJlbDogJ05vJyxcbiAgICAgIHZhbHVlOiAnbm8nLFxuICAgICAgb3B0aW9uOiB7XG4gICAgICAgIHR5cGU6ICdyZWplY3QnXG4gICAgICB9XG4gICAgfSk7XG4gIH1cbiAgcmV0dXJuIG9wdGlvbnM7XG59XG4iXSwibWFwcGluZ3MiOiJBQUFBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0E7QUFDQTtBQUNBO0FBQ0EiLCJpZ25vcmVMaXN0IjpbXX0=
