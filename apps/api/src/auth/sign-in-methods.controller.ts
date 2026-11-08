import { Controller, Get, Inject, SerializeOptions } from "@nestjs/common";
import { ApiOkResponse } from "@nestjs/swagger";
import { signInMethodsSchema } from "@repo/auth";

import { Public } from "#src/auth/decorators";
import { type ApiEnv, ENV } from "#src/env";

@Controller("sign-in-methods")
export class SignInMethodsController {
  constructor(@Inject(ENV) private readonly env: ApiEnv) {}

  /** The methods of AUTH_METHODS, which the sign-in page offers. */
  @Get()
  @Public()
  @SerializeOptions({ schema: signInMethodsSchema })
  @ApiOkResponse({ standardSchema: signInMethodsSchema })
  listSignInMethods() {
    return { methods: this.env.AUTH_METHODS };
  }
}
