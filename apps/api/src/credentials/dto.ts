import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';

export class ConnectTelegramDto {
  @ApiProperty({
    description: 'Bot token from @BotFather. Stored encrypted and never returned.',
  })
  @IsString()
  @MinLength(20)
  @MaxLength(200)
  botToken!: string;

  @ApiProperty({
    description: 'Channel to post to: an @handle such as @my_channel, or a numeric chat id.',
    example: '@my_channel',
  })
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  chatId!: string;
}

export class SelectFacebookPageDto {
  @ApiProperty({
    description: 'Id of the Facebook Page to publish as. Must be one this account administers.',
    example: '147068215000000',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  pageId!: string;
}
