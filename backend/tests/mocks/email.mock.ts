export const emailMock = {
  sendVerificationEmail: jest.fn().mockImplementation((_email: string, _token: string) => Promise.resolve(true)),
  sendPasswordResetEmail: jest.fn().mockImplementation((_email: string, _token: string) => Promise.resolve(true)),
  sendWelcomeEmail: jest.fn().mockImplementation((_email: string, _name: string) => Promise.resolve(true)),
  sendPaymentConfirmation: jest.fn().mockImplementation((_email: string, _amount: number, _plan: string) => Promise.resolve(true)),
  sendSubscriptionUpdate: jest.fn().mockImplementation((_email: string, _oldPlan: string, _newPlan: string) => Promise.resolve(true)),
};

export default emailMock;
