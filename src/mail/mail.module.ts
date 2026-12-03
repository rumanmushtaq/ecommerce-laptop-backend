import { Global, Logger, Module } from '@nestjs/common'
import { config, isProduction } from '../config'
import { MAIL_SETTINGS, MailService, mailSettingsFromConfig } from './mail.service'

@Global()
@Module({
  providers: [
    {
      provide: MAIL_SETTINGS,
      useFactory: () => {
        const settings = mailSettingsFromConfig(config)
        if (isProduction && settings.mode === 'console') {
          new Logger('Mail').warn('Neither SMTP_USER/SMTP_PASS nor RESEND_API_KEY is set: emails (with their links) are only written to this log')
        }
        return settings
      },
    },
    MailService,
  ],
  exports: [MailService],
})
export class MailModule {}
