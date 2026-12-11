import { LOOM_PRODUCT_NAME } from '../../constants/product.js'
import { BASH_TOOL_NAME } from '../BashTool/toolName.js'

// Use a string constant for tool names to avoid circular dependencies
export const FILE_READ_TOOL_NAME = 'Read'

export const FILE_UNCHANGED_STUB =
  'File unchanged since last read. The content from the earlier Read tool_result in this conversation is still current — refer to that instead of re-reading.'

export const MAX_LINES_TO_READ = 2000

export const DESCRIPTION = 'Read an authorized local file or an attachment in the current session.'

export const LINE_FORMAT_INSTRUCTION =
  '- Results are returned using cat -n format, with line numbers starting at 1'

export const OFFSET_INSTRUCTION_DEFAULT =
  "- You can optionally specify a line offset and limit (especially handy for long files), but it's recommended to read the whole file by not providing these parameters"

export const OFFSET_INSTRUCTION_TARGETED =
  '- When you already know which part of the file you need, only read that part. This can be important for larger files.'

/**
 * Renders the Read tool prompt template.  The caller (FileReadTool) supplies
 * the runtime-computed parts.
 */
export function renderPromptTemplate(
  lineFormat: string,
  maxSizeInstruction: string,
  offsetInstruction: string,
): string {
  return `Reads a permitted local file or a session attachment. An unavailable or unauthorized input returns an error.

Usage:
- Supply an absolute file_path or an attachment_id provided with this conversation. Use exactly one.
- By default, it reads up to ${MAX_LINES_TO_READ} lines starting from the beginning of the file${maxSizeInstruction}
${offsetInstruction}
${lineFormat}
- This tool allows ${LOOM_PRODUCT_NAME} to read images when the model supports image input.
- For a local PDF text read, use pdf_mode: "text" and pages, e.g. "1-5", up to 20 pages per request. To continue within one page, specify that page with offset and limit. For scanned pages use pages with pdf_mode: "image" when image input is enabled.
- This tool reads DOCX body paragraphs and tables as local text. Use offset and limit for logical lines; a table row is one line. Images appear as numbered placeholders. To inspect an image, read the same file_path or attachment_id with docx_image set to the indicated number.
- This tool can read Jupyter notebooks (.ipynb files) and returns all cells with their outputs, combining code, text, and visualizations.
- This tool can only read files, not directories. To read a directory, use an ls command via the ${BASH_TOOL_NAME} tool.
- You will regularly be asked to read screenshots. If the user provides a path to a screenshot, ALWAYS use this tool to view the file at the path. This tool will work with all temporary file paths.
- If you read a file that exists but has empty contents you will receive a system reminder warning in place of file contents.`
}
