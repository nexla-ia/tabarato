import { IsBoolean, IsOptional, IsString, IsUrl, MaxLength } from 'class-validator'

export class UpdateUserDto {
  @IsString()
  @IsOptional()
  @MaxLength(120)
  name?: string

  @IsString()
  @IsOptional()
  @MaxLength(20)
  phone?: string

  // avatarUrl é servido a outros usuários (avaliações) — valida URL e limita tamanho.
  @IsUrl()
  @IsOptional()
  @MaxLength(2048)
  avatarUrl?: string

  @IsString()
  @IsOptional()
  @MaxLength(100)
  city?: string

  @IsString()
  @IsOptional()
  @MaxLength(40)
  state?: string

  // Aceite dos Termos de Uso e da Política de Privacidade (checkbox ao completar o cadastro feito com Google/Apple).
  // Opcional na validação para não quebrar app antigo; o app novo sempre manda.
  @IsBoolean()
  @IsOptional()
  acceptedTerms?: boolean

  @IsString()
  @IsOptional()
  @MaxLength(20)
  termsVersion?: string
}
