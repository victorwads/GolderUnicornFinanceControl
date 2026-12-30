import { createBrowserRouter } from 'react-router-dom';

import { withRepos } from '@componentsDeprecated/WithRepo';

import TabScreen from '@features/tabs/TabScreen';
import EmptyScreen from '@features/commons/EmptyScreen';
import GroceryItemForm from '@features/groceries/GroceryItemForm';
import GroceriesMainScreen from '@features/groceries/GroceriesMainScreen';
import GroceriesTrashScreen from '@features/groceries/GroceriesTrashScreen';
import SubscriptionsRouter from '@features/subscriptions/SubscriptionsRouter';
import MasterDetailShell from '@layouts/core/MasterDetailShell';

import LoginScreen from '@pages/auth/LoginScreen.page';
import AddAccountTransactionPage from '@pages/accounts/AddAccountTransaction.page';
import AccountsListPage from '@pages/accounts/AccountsList.page';
import CreateBankAccountPage from '@pages/accounts/CreateBankAccount.page';
import MorePage from '@pages/settings/More.page';
import ConnectedAccountsPage from '@pages/settings/ConnectedAccounts.page';
import SettingsPage from '@pages/settings/Settings.page';
import LanguagePage from '@pages/settings/Language.page';
import DeveloperPage from '@pages/settings/Developer.page';
import ResourceUsagePage from '@pages/settings/ResourceUsage.page';
import HomePage from '@pages/core/Home.page';
import TimelinePage from '@pages/core/Timeline.page';
import TimelineImportPage from '@pages/core/TimelineImport.page';
import CategoryReviewPage from '@pages/transactions/CategoryReview.page';
import SpendingPage from '@pages/spending/Spending.page';
import CreateRecurrentPage from '@pages/transactions/CreateRecurrent.page';
import RecurrentsListPage from '@pages/transactions/RecurrentsList.page';
import InvoicesListPage from '@pages/transactions/InvoicesList.page';
import CreateTransferPage from '@pages/transactions/CreateTransfer.page';
import PrivacyPage from '@pages/privacy/Privacy.page';
import DeleteAccountPage from '@pages/privacy/DeleteAccount.page';
import ExportDataPage from '@pages/privacy/ExportData.page';
import PolicyPage from '@pages/privacy/Policy.page';
import TermsPage from '@pages/privacy/Terms.page';
import CategoriesListPage from '@pages/categories/CategoriesList.page';
import CreateCategoryPage from '@pages/categories/CreateCategory.page';
import CreditCardsListPage from '@pages/credit-cards/CreditCardsList.page';
import CreateCreditCardPage from '@pages/credit-cards/CreateCreditCard.page';
import UnpaidInvoicesPage from '@pages/credit-cards/UnpaidInvoices.page';
import AddCreditCardTransactionPage from '@pages/credit-cards/AddCreditCardTransaction.page';
import AssistantHistoryPage from '@pages/assistant/AssistantHistory.page';
import AssistantConversationPage from '@pages/assistant/AssistantConversation.page';
import AssistantSessionRoot from './assistant/AIChatbox.page';

const privateRouterRoutes = [
  {
    element: <TabScreen />,
    children: [
      { index: true, element: <HomePage /> },
      { path: 'timeline/filters', element: <TimelinePage /> },
      { path: 'timeline/import', element: <TimelineImportPage /> },
      { path: 'timeline/uncategorized', element: <CategoryReviewPage /> },
      { path: 'spending', element: <SpendingPage /> },
      {
        path: 'timeline',
        element: (
          <MasterDetailShell
            basePath="/timeline"
            listPane={<TimelinePage embedded />}
          />
        ),
        children: [
          { index: true, element: <TimelinePage /> },
          { path: 'entry/account/expense/create', element: <AddAccountTransactionPage /> },
          { path: 'entry/account/income/create', element: <AddAccountTransactionPage /> },
          { path: 'entry/account/:id', element: <AddAccountTransactionPage /> },
          { path: 'entry/credit/create', element: <AddCreditCardTransactionPage /> },
          { path: 'entry/credit/:id', element: <AddCreditCardTransactionPage /> },
          { path: 'entry/transfer/create', element: <CreateTransferPage /> },
          { path: 'entry/transfer/:id', element: <CreateTransferPage /> },
          {
            path: 'entry/creditcards/:cardId/invoices/:selected?',
            element: <InvoicesListPage />,
          },
        ],
      },
      {
        path: 'recurrents',
        element: withRepos(
          <MasterDetailShell
            basePath="/recurrents"
            listPane={<RecurrentsListPage />}
          />,
          'recurrentTransactions', 'accounts', 'creditCards', 'categories'
        ),
        children: [
          { index: true, element: <RecurrentsListPage /> },
          { path: 'create', element: <CreateRecurrentPage /> },
          { path: ':id', element: <CreateRecurrentPage /> },
        ],
      },
      { path: 'groceries', element: withRepos(<GroceriesMainScreen />, 'groceries', 'products') },
      { path: 'groceries/removed', element: withRepos(<GroceriesTrashScreen />, 'groceries') },
      {
        path: 'assistant',
        element: withRepos(
          <MasterDetailShell
            basePath="/assistant"
            listPane={<AssistantHistoryPage embedded />}
          />,
          'aiCalls', 'resourcesUse'
        ),
        children: [
          { index: true, element: <AssistantHistoryPage /> },
          { path: ':conversationId', element: <AssistantConversationPage /> },
        ],
      },
      { path: 'me/linkedaccounts', element: withRepos(<ConnectedAccountsPage />, 'user') },
      { path: 'me/resource-usage', element: withRepos(<ResourceUsagePage />,  'resourcesUse', 'aiCalls') },
      { path: 'me/privacy', element: <PrivacyPage /> },
      { path: 'me/privacy/delete', element: <DeleteAccountPage /> },
      { path: 'me/privacy/export', element: <ExportDataPage /> },
      { path: 'settings', element: <MorePage /> },
      { path: 'settings/app', element: <SettingsPage /> },
      { path: 'settings/language', element: <LanguagePage /> },
      { path: 'settings/developer', element: <DeveloperPage /> },
      {
        path: 'accounts',
        // The lists show what is on the device at once; the forms wait for the server
        element: withRepos(
          <MasterDetailShell
            basePath="/accounts"
            listPane={<AccountsListPage embedded />}
          />
        ),
        children: [
          { index: true, element: <AccountsListPage /> },
          { path: 'create', element: withRepos(<CreateBankAccountPage />, 'accounts', 'banks') },
          { path: ':id', element: withRepos(<CreateBankAccountPage />, 'accounts', 'banks') },
        ],
      },
      {
        path: 'creditcards',
        element: withRepos(
          <MasterDetailShell
            basePath="/creditcards"
            listPane={<CreditCardsListPage embedded />}
          />
        ),
        children: [
          { index: true, element: <CreditCardsListPage /> },
          { path: 'create', element: withRepos(<CreateCreditCardPage />, 'creditCards', 'banks', 'accounts') },
          { path: 'unpaid', element: withRepos(<UnpaidInvoicesPage />, 'creditCards') },
          { path: ':id', element: withRepos(<CreateCreditCardPage />, 'creditCards', 'banks', 'accounts') },
        ],
      },
      {
        path: 'creditcards/:cardId/invoices/:selected?',
        element: (
          <MasterDetailShell
            basePath="/creditcards/:cardId/invoices/:selected?"
            listPane={<InvoicesListPage embedded />}
          />
        ),
        children: [
          { index: true, element: <InvoicesListPage /> },
          { path: 'entry/credit/:registryId', element: <AddCreditCardTransactionPage /> },
        ],
      },
      {
        path: 'categories',
        element: withRepos(
          <MasterDetailShell
            basePath="/categories"
            listPane={<CategoriesListPage embedded />}
          />
        ),
        children: [
          { index: true, element: <CategoriesListPage /> },
          { path: 'create', element: withRepos(<CreateCategoryPage />, 'categories') },
          { path: ':id', element: withRepos(<CreateCategoryPage />, 'categories') },
        ],
      },
      { path: '/groceries/create', element: <GroceryItemForm /> },
      { path: '/groceries/:id/edit', element: withRepos(<GroceryItemForm />, 'groceries') },
      { path: '/subscriptions/*', element: <SubscriptionsRouter /> },
    ],
  },
  { path: '/subscriptions/*', element: <SubscriptionsRouter /> },
  { path: '/privacy/terms', element: <TermsPage /> },
  { path: '/privacy/policy', element: <PolicyPage /> },
  { path: '*', element: <EmptyScreen title='Not Found' /> },
];

export const privateRouter = createBrowserRouter([
  {
    path: '/',
    element: <AssistantSessionRoot />,
    children: privateRouterRoutes,
  },
])

export const publicRouter = createBrowserRouter([
  { path: '/', element: <LoginScreen /> },
  { path: '/subscriptions/*', element: <SubscriptionsRouter /> },
  { path: '/privacy/terms', element: <TermsPage /> },
  { path: '/privacy/policy', element: <PolicyPage /> },
  { path: '*', element: <LoginScreen /> },
])
