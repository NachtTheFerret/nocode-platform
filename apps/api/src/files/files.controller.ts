import {
  BadRequestException,
  Controller,
  Get,
  Header,
  HttpStatus,
  Logger,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
  SerializeOptions,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiPayloadTooLargeResponse,
  ApiProduces,
  ApiUnsupportedMediaTypeResponse,
} from "@nestjs/swagger";
import { fileSchema } from "@repo/schemas";

// feature:auth
import { Public } from "#src/auth/decorators";
// end feature:auth
import { FilesService } from "#src/files/files.service";
import type { Upload } from "#src/files/upload.storage";

/** The headers of a download, which an error before its first byte takes back. */
interface Download {
  setHeader(name: string, value: string): unknown;
  removeHeader(name: string): unknown;
}

/** Images and PDFs open in the browser; anything else downloads. */
function contentDisposition(contentType: string, filename: string) {
  const inline = contentType.startsWith("image/") || contentType === "application/pdf";
  const ascii = filename.replace(/[^\x20-\x7e]|["\\]/g, "_");
  // RFC 8187 allows none of ' ( ) *, which encodeURIComponent keeps.
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

@Controller("files")
export class FilesController {
  private readonly logger = new Logger(FilesController.name);

  constructor(private readonly files: FilesService) {}

  // feature:images
  /** Images are also served resized by imgproxy, under /img (see @repo/files). */
  // end feature:images
  @Post()
  @UseInterceptors(FileInterceptor("file"))
  @SerializeOptions({ schema: fileSchema })
  @ApiConsumes("multipart/form-data")
  @ApiBody({
    schema: {
      type: "object",
      properties: { file: { type: "string", format: "binary" } },
      required: ["file"],
    },
  })
  @ApiCreatedResponse({ standardSchema: fileSchema })
  @ApiBadRequestResponse({ description: "No file, or an image that cannot be read" })
  @ApiPayloadTooLargeResponse({ description: "Above the size limit of its type" })
  @ApiUnsupportedMediaTypeResponse({ description: "A type of file that is not accepted" })
  uploadFile(@UploadedFile() file: Upload | undefined) {
    if (!file) {
      throw new BadRequestException("Send the file in the `file` field");
    }
    return file.uploaded;
  }

  @Get(":fileId/content")
  // feature:auth
  // Its id cannot be guessed: whoever has the link may download it.
  @Public()
  // end feature:auth
  // Even a document opened in the browser runs nothing.
  @Header("Content-Security-Policy", "sandbox; default-src 'none'")
  @ApiProduces("application/octet-stream")
  @ApiOkResponse({ schema: { type: "string", format: "binary" } })
  @ApiNotFoundResponse()
  async downloadFile(
    @Param("fileId", ParseUUIDPipe) fileId: string,
    @Res({ passthrough: true }) response: Download,
  ) {
    const { file, content } = await this.files.open(fileId);
    // A file never changes: its id names its content. Set here, as @Header would also apply to
    // the errors, which may not last.
    response.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    const download = new StreamableFile(content, {
      type: file.contentType,
      length: file.bytes,
      disposition: contentDisposition(file.contentType, file.filename),
    });
    // The storage failed before the first byte: a failure of the server, kept by no cache, not
    // the 400 of Nest. Once the bytes go, Nest cuts the response, so it does not look whole.
    const cut = download.errorHandler;
    download.setErrorHandler((error, sent) => {
      if (sent.headersSent || sent.destroyed) {
        cut(error, sent);
        return;
      }
      this.logger.error({ err: error }, "The storage failed a download");
      for (const name of [
        "Cache-Control",
        "Content-Type",
        "Content-Length",
        "Content-Disposition",
      ]) {
        response.removeHeader(name);
      }
      sent.statusCode = HttpStatus.SERVICE_UNAVAILABLE;
      sent.send("Service Unavailable");
    });
    return download;
  }
}
