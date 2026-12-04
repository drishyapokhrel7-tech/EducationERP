import { BlankAsUndefined } from "../../../common/dto/blank-as-undefined";
import { IsEnum, IsOptional, IsString, MinLength } from "class-validator";
import { AccountType } from "@prisma/client";

export class CreateAccountDto {
  // Optional: left blank, the system numbers it (common/next-code.ts).
  @IsOptional()
  @BlankAsUndefined()
  @IsString()
  @MinLength(1)
  code?: string;

  @IsString()
  @MinLength(2)
  name!: string;

  @IsEnum(AccountType)
  type!: AccountType;

  @IsOptional()
  @IsString()
  parentId?: string;

  @IsOptional()
  @IsString()
  description?: string;
}
