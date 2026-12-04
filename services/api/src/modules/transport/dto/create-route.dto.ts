import { BlankAsUndefined } from "../../../common/dto/blank-as-undefined";
import { IsOptional, IsString, MinLength } from "class-validator";

export class CreateRouteDto {
  @IsString()
  @MinLength(1)
  name!: string;

  // Optional: left blank, the system numbers it (common/next-code.ts).
  @IsOptional()
  @BlankAsUndefined()
  @IsString()
  @MinLength(1)
  code?: string;

  @IsOptional()
  @IsString()
  vehicleId?: string;

  @IsOptional()
  @IsString()
  driverId?: string;
}
