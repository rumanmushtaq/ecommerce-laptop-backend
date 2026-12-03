import { Module } from '@nestjs/common'
import { AuthModule } from '../auth/auth.module'
import { ExpenseCategoriesService } from './expense-categories.service'
import { CronController, ExpenseCategoriesController, ExpensesController, RecurringExpensesController } from './expenses.controller'
import { ExpensesService } from './expenses.service'
import { RecurringExpensesService } from './recurring-expenses.service'

/** Expense categories, expenses, recurring expenses and their daily cron (docs/money-content-contract.md). */
@Module({
  imports: [AuthModule],
  controllers: [ExpenseCategoriesController, ExpensesController, RecurringExpensesController, CronController],
  providers: [ExpenseCategoriesService, ExpensesService, RecurringExpensesService],
})
export class ExpensesModule {}
