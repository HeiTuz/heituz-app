// iOS twin of android HeituzCloudAuth.kt: Google login through a PKCE loopback flow. The system
// web session (ASWebAuthenticationSession) opens the authorization URL; the 127.0.0.1 listener
// receives the OAuth redirect and answers 302 heituz://auth-return, which closes the session.

#import <AuthenticationServices/AuthenticationServices.h>
#import <CommonCrypto/CommonDigest.h>
#import <Foundation/Foundation.h>
#import <Security/Security.h>
#import <UIKit/UIKit.h>

#include <arpa/inet.h>
#include <netinet/in.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>

#include "HybridObject.hpp"
#include "JSIConverter+Promise.hpp"
#include "Promise.hpp"
#include "Prototype.hpp"

#include <atomic>
#include <memory>
#include <stdexcept>
#include <string>

static const NSTimeInterval kHeituzHttpTimeout = 15.0;
static const int kHeituzLoopbackTimeoutMs = 180000;
static const int kHeituzPollSliceMs = 250;
static const int kHeituzMaxRequestBytes = 16384;
static NSString* const kHeituzAuthReturnUri = @"heituz://auth-return";

static ASWebAuthenticationSession* gHeituzAuthSession = nil;
static id gHeituzAuthPresenter = nil;

static ASPresentationAnchor heituzPresentationAnchor() {
  for (UIScene* scene in UIApplication.sharedApplication.connectedScenes) {
    if (![scene isKindOfClass:UIWindowScene.class]) continue;
    for (UIWindow* window in ((UIWindowScene*)scene).windows) {
      if (window.isKeyWindow) return window;
    }
  }
  return [UIWindow new];
}

@interface HeituzAuthPresenter : NSObject <ASWebAuthenticationPresentationContextProviding>
@end

@implementation HeituzAuthPresenter

- (ASPresentationAnchor)presentationAnchorForWebAuthenticationSession:(ASWebAuthenticationSession*)session
{
  (void)session;
  return heituzPresentationAnchor();
}

@end

@interface HeituzAppleSignInDelegate : NSObject <ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding>
@property (nonatomic, strong) dispatch_semaphore_t semaphore;
@property (nonatomic, strong) ASAuthorizationController* controller;
@property (nonatomic, copy) NSString* identityToken;
@property (nonatomic, copy) NSString* errorMessage;
@property (nonatomic, assign) BOOL cancelled;
@end

@implementation HeituzAppleSignInDelegate {
  std::atomic<bool> _signaled;
}

- (void)signalDone
{
  if (!_signaled.exchange(true) && self.semaphore != nil) {
    dispatch_semaphore_signal(self.semaphore);
  }
}

- (void)authorizationController:(ASAuthorizationController*)controller
   didCompleteWithAuthorization:(ASAuthorization*)authorization
{
  (void)controller;
  if ([authorization.credential isKindOfClass:ASAuthorizationAppleIDCredential.class]) {
    ASAuthorizationAppleIDCredential* credential = (ASAuthorizationAppleIDCredential*)authorization.credential;
    if (credential.identityToken.length > 0) {
      self.identityToken = [[NSString alloc] initWithData:credential.identityToken encoding:NSUTF8StringEncoding];
    }
  }
  [self signalDone];
}

- (void)authorizationController:(ASAuthorizationController*)controller
           didCompleteWithError:(NSError*)error
{
  (void)controller;
  if (error.code == ASAuthorizationErrorCanceled) {
    self.cancelled = YES;
  } else {
    self.errorMessage = error.localizedDescription.length > 0
        ? error.localizedDescription
        : @"Apple 로그인에 실패했어요.";
  }
  [self signalDone];
}

- (ASPresentationAnchor)presentationAnchorForAuthorizationController:(ASAuthorizationController*)controller
{
  (void)controller;
  return heituzPresentationAnchor();
}

@end

namespace heituz {

using margelo::nitro::Promise;

namespace {

struct AuthFlow {
  std::atomic<bool> callbackSeen{false};
  std::atomic<bool> cancelled{false};
  std::atomic<bool> startFailed{false};
};

struct CallbackResult {
  bool done = false;
  NSString* code = nil;
  NSString* state = nil;
};

std::atomic<bool> gBusy{false};

[[noreturn]] void fail(NSString* message) {
  throw std::runtime_error(message.UTF8String ?: "로그인에 실패했어요.");
}

NSString* base64UrlNoPad(NSData* data) {
  NSString* text = [data base64EncodedStringWithOptions:0];
  text = [text stringByReplacingOccurrencesOfString:@"+" withString:@"-"];
  text = [text stringByReplacingOccurrencesOfString:@"/" withString:@"_"];
  return [text stringByReplacingOccurrencesOfString:@"=" withString:@""];
}

NSString* normalizeBaseUrl(NSString* raw) {
  NSString* trimmed = [raw stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
  while ([trimmed hasSuffix:@"/"]) trimmed = [trimmed substringToIndex:trimmed.length - 1];
  BOOL https = [trimmed hasPrefix:@"https://"];
  if (!https && ![trimmed hasPrefix:@"http://127.0.0.1:"]) fail(@"클라우드 주소가 올바르지 않아요.");
  NSURLComponents* parts = [NSURLComponents componentsWithString:trimmed];
  BOOL badHttp = !https && (![parts.host isEqualToString:@"127.0.0.1"] || parts.port.intValue <= 0);
  if (parts == nil || parts.host.length == 0 || parts.user != nil || parts.query != nil ||
      parts.fragment != nil || badHttp) {
    fail(@"클라우드 주소가 올바르지 않아요.");
  }
  return trimmed;
}

NSDictionary* parseJsonObject(NSData* data) {
  id parsed = data.length > 0 ? [NSJSONSerialization JSONObjectWithData:data options:0 error:nil] : nil;
  if (![parsed isKindOfClass:NSDictionary.class]) fail(@"로그인 서버 응답을 확인하지 못했어요.");
  return parsed;
}

NSDictionary* postJson(NSString* url, NSDictionary* payload) {
  NSMutableURLRequest* request = [NSMutableURLRequest requestWithURL:[NSURL URLWithString:url]];
  request.HTTPMethod = @"POST";
  request.timeoutInterval = kHeituzHttpTimeout;
  request.HTTPBody = [NSJSONSerialization dataWithJSONObject:payload options:0 error:nil];
  [request setValue:@"application/json; charset=utf-8" forHTTPHeaderField:@"Content-Type"];
  [request setValue:@"application/json" forHTTPHeaderField:@"Accept"];
  __block NSData* body = nil;
  __block NSInteger status = 0;
  dispatch_semaphore_t done = dispatch_semaphore_create(0);
  NSURLSessionConfiguration* config = NSURLSessionConfiguration.ephemeralSessionConfiguration;
  NSURLSession* session = [NSURLSession sessionWithConfiguration:config];
  [[session dataTaskWithRequest:request completionHandler:^(NSData* data, NSURLResponse* response, NSError* error) {
    body = data;
    status = [response isKindOfClass:NSHTTPURLResponse.class] ? ((NSHTTPURLResponse*)response).statusCode : 0;
    dispatch_semaphore_signal(done);
  }] resume];
  dispatch_semaphore_wait(done, DISPATCH_TIME_FOREVER);
  [session finishTasksAndInvalidate];
  if (status != 200) {
    id errorBody = body.length > 0 ? [NSJSONSerialization JSONObjectWithData:body options:0 error:nil] : nil;
    id code = [errorBody isKindOfClass:NSDictionary.class] ? errorBody[@"code"] : nil;
    if ([code isKindOfClass:NSString.class] && [code length] > 0) {
      fail([NSString stringWithFormat:@"로그인 요청에 실패했어요. (%@)", code]);
    }
    fail([NSString stringWithFormat:@"로그인 서버 응답 오류 (%ld)", (long)status]);
  }
  return parseJsonObject(body);
}

int listenLoopback(int* port) {
  int fd = socket(AF_INET, SOCK_STREAM, 0);
  if (fd < 0) fail(@"로그인 연결을 준비하지 못했어요.");
  int reuse = 1;
  setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &reuse, sizeof(reuse));
  sockaddr_in addr{};
  addr.sin_family = AF_INET;
  addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  addr.sin_port = 0;
  socklen_t length = sizeof(addr);
  if (bind(fd, (sockaddr*)&addr, sizeof(addr)) != 0 || listen(fd, 4) != 0 ||
      getsockname(fd, (sockaddr*)&addr, &length) != 0) {
    close(fd);
    fail(@"로그인 연결을 준비하지 못했어요.");
  }
  *port = ntohs(addr.sin_port);
  return fd;
}

NSString* readRequestLine(int client) {
  timeval timeout{5, 0};
  setsockopt(client, SOL_SOCKET, SO_RCVTIMEO, &timeout, sizeof(timeout));
  NSMutableData* buffer = [NSMutableData data];
  char chunk[1024];
  NSData* terminator = [@"\r\n\r\n" dataUsingEncoding:NSASCIIStringEncoding];
  while (buffer.length < kHeituzMaxRequestBytes) {
    ssize_t count = recv(client, chunk, sizeof(chunk), 0);
    if (count <= 0) break;
    [buffer appendBytes:chunk length:(NSUInteger)count];
    if ([buffer rangeOfData:terminator options:0 range:NSMakeRange(0, buffer.length)].location != NSNotFound) break;
  }
  NSString* text = [[NSString alloc] initWithData:buffer encoding:NSUTF8StringEncoding];
  return [text componentsSeparatedByString:@"\r\n"].firstObject;
}

void writeResponse(int client, NSString* status, NSString* extraHeaders, NSString* body) {
  NSData* bodyData = [body dataUsingEncoding:NSUTF8StringEncoding];
  NSString* head = [NSString stringWithFormat:
      @"HTTP/1.1 %@\r\n%@Content-Type: text/html; charset=utf-8\r\nContent-Length: %lu\r\n"
       "Cache-Control: no-store\r\nConnection: close\r\n\r\n",
      status, extraHeaders, (unsigned long)bodyData.length];
  NSData* headData = [head dataUsingEncoding:NSASCIIStringEncoding];
  send(client, headData.bytes, headData.length, 0);
  if (bodyData.length > 0) send(client, bodyData.bytes, bodyData.length, 0);
}

NSString* fallbackHtml(BOOL cancelled) {
  NSString* heading = cancelled ? @"로그인이 취소됐어요" : @"로그인을 마쳤어요";
  NSString* subtitle = cancelled
      ? @"자동으로 돌아가지 않으면 아래 버튼을 눌러 HeiTuz 앱으로 돌아가 주세요."
      : @"잠시 후 HeiTuz 앱으로 이동해요. 자동으로 열리지 않으면 아래 버튼을 눌러 주세요.";
  return [NSString stringWithFormat:
      @"<!doctype html><html lang=\"ko\"><head><meta charset=\"utf-8\">"
       "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>HeiTuz</title></head>"
       "<body style=\"font-family:-apple-system,sans-serif;text-align:center;padding:48px 24px\">"
       "<h1>%@</h1><p>%@</p><p><a href=\"%@\">HeiTuz 앱으로 돌아가기</a></p></body></html>",
      heading, subtitle, kHeituzAuthReturnUri];
}

NSString* queryValue(NSURLComponents* parts, NSString* name) {
  for (NSURLQueryItem* item in parts.queryItems) {
    if ([item.name isEqualToString:name]) return item.value ?: @"";
  }
  return @"";
}

CallbackResult handleClient(int client, NSString* expectedState, AuthFlow& flow) {
  NSArray<NSString*>* line = [readRequestLine(client) componentsSeparatedByString:@" "];
  NSURLComponents* parts = nil;
  if (line.count >= 2 && [line[0] isEqualToString:@"GET"] && [line[1] hasPrefix:@"/"]) {
    parts = [NSURLComponents componentsWithString:[@"http://127.0.0.1" stringByAppendingString:line[1]]];
  }
  if (parts == nil || ![parts.path isEqualToString:@"/callback"]) {
    writeResponse(client, @"404 Not Found", @"", @"");
    return {};
  }
  flow.callbackSeen = true;
  BOOL hasError = queryValue(parts, @"error").length > 0;
  NSString* location = [NSString stringWithFormat:@"Location: %@\r\n", kHeituzAuthReturnUri];
  writeResponse(client, @"302 Found", location, fallbackHtml(hasError));
  if (hasError) fail(@"Google 로그인이 취소됐어요.");
  NSString* code = queryValue(parts, @"code");
  NSString* state = queryValue(parts, @"state");
  if (![state isEqualToString:expectedState] || code.length == 0) fail(@"로그인 응답을 확인하지 못했어요.");
  return {true, code, state};
}

CallbackResult awaitCallback(int listenFd, NSString* expectedState, AuthFlow& flow) {
  NSDate* deadline = [NSDate dateWithTimeIntervalSinceNow:kHeituzLoopbackTimeoutMs / 1000.0];
  while (true) {
    if (flow.startFailed) fail(@"브라우저를 열지 못했어요.");
    if (flow.cancelled && !flow.callbackSeen) fail(@"Google 로그인이 취소됐어요.");
    if (deadline.timeIntervalSinceNow <= 0) fail(@"로그인 시간이 초과됐어요.");
    pollfd descriptor{listenFd, POLLIN, 0};
    if (poll(&descriptor, 1, kHeituzPollSliceMs) <= 0) continue;
    int client = accept(listenFd, nullptr, nullptr);
    if (client < 0) continue;
    CallbackResult result;
    try {
      result = handleClient(client, expectedState, flow);
    } catch (...) {
      close(client);
      throw;
    }
    close(client);
    if (result.done) return result;
  }
}

void startWebSession(NSString* authorizationUrl, std::shared_ptr<AuthFlow> flow) {
  dispatch_async(dispatch_get_main_queue(), ^{
    NSURL* url = [NSURL URLWithString:authorizationUrl];
    auto session = [[ASWebAuthenticationSession alloc] initWithURL:url
                                                  callbackURLScheme:@"heituz"
                                                  completionHandler:^(NSURL* callbackURL, NSError* error) {
      if (!flow->callbackSeen) flow->cancelled = true;
    }];
    gHeituzAuthPresenter = [HeituzAuthPresenter new];
    session.presentationContextProvider = gHeituzAuthPresenter;
    session.prefersEphemeralWebBrowserSession = NO;
    gHeituzAuthSession = session;
    if (![session start]) flow->startFailed = true;
  });
}

void endWebSession() {
  dispatch_async(dispatch_get_main_queue(), ^{
    [gHeituzAuthSession cancel];
    gHeituzAuthSession = nil;
    gHeituzAuthPresenter = nil;
  });
}

NSString* normalizeSessionJson(NSDictionary* json) {
  NSString* token = [json[@"token"] isKindOfClass:NSString.class] ? json[@"token"] : @"";
  NSNumber* expiresAt = [json[@"expiresAt"] isKindOfClass:NSNumber.class] ? json[@"expiresAt"] : @0;
  NSDictionary* session = [json[@"session"] isKindOfClass:NSDictionary.class] ? json[@"session"] : nil;
  id sessionAccount = session[@"accountId"];
  BOOL hasSessionAccount = [sessionAccount isKindOfClass:NSString.class] && [sessionAccount length] > 0;
  id accountValue = hasSessionAccount ? sessionAccount : json[@"accountId"];
  NSString* accountId = [accountValue isKindOfClass:NSString.class] ? accountValue : @"";
  id emailValue = (session != nil && session[@"email"] != nil) ? session[@"email"] : json[@"email"];
  NSString* email = [emailValue isKindOfClass:NSString.class] ? emailValue : @"";
  if (token.length == 0 || accountId.length == 0 || expiresAt.longLongValue <= 0) {
    fail(@"로그인 세션을 확인하지 못했어요.");
  }
  NSDictionary* out = @{@"token": token, @"expiresAt": expiresAt, @"accountId": accountId, @"email": email};
  NSData* data = [NSJSONSerialization dataWithJSONObject:out options:0 error:nil];
  return [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
}

NSString* pkceChallenge(NSString* verifier) {
  NSData* input = [verifier dataUsingEncoding:NSASCIIStringEncoding];
  unsigned char digest[CC_SHA256_DIGEST_LENGTH];
  CC_SHA256(input.bytes, (CC_LONG)input.length, digest);
  return base64UrlNoPad([NSData dataWithBytes:digest length:sizeof(digest)]);
}

NSString* loginBlocking(NSString* rawBaseUrl) {
  NSString* base = normalizeBaseUrl(rawBaseUrl);
  uint8_t bytes[32];
  if (SecRandomCopyBytes(kSecRandomDefault, sizeof(bytes), bytes) != errSecSuccess) fail(@"로그인을 준비하지 못했어요.");
  NSString* verifier = base64UrlNoPad([NSData dataWithBytes:bytes length:sizeof(bytes)]);
  int port = 0;
  int listenFd = listenLoopback(&port);
  auto flow = std::make_shared<AuthFlow>();
  try {
    NSDictionary* startPayload = @{
      @"redirectUri": [NSString stringWithFormat:@"http://127.0.0.1:%d/callback", port],
      @"codeChallenge": pkceChallenge(verifier),
      @"provider": @"google",
      @"platform": @"ios",
    };
    NSDictionary* started = postJson([base stringByAppendingString:@"/v1/auth/start"], startPayload);
    NSString* authorizationUrl = [started[@"authorizationUrl"] isKindOfClass:NSString.class] ? started[@"authorizationUrl"] : @"";
    NSString* state = [started[@"state"] isKindOfClass:NSString.class] ? started[@"state"] : @"";
    if (![authorizationUrl hasPrefix:@"https://"] || state.length == 0) fail(@"로그인 시작 주소를 확인하지 못했어요.");
    startWebSession(authorizationUrl, flow);
    CallbackResult callback = awaitCallback(listenFd, state, *flow);
    NSDictionary* finishPayload = @{@"state": callback.state, @"code": callback.code, @"codeVerifier": verifier};
    NSDictionary* finished = postJson([base stringByAppendingString:@"/v1/auth/finish"], finishPayload);
    endWebSession();
    close(listenFd);
    return normalizeSessionJson(finished);
  } catch (...) {
    endWebSession();
    close(listenFd);
    throw;
  }
}

NSString* loginAppleBlocking(NSString* rawBaseUrl) {
  NSString* base = normalizeBaseUrl(rawBaseUrl);
  NSDictionary* challenge = postJson(
      [base stringByAppendingString:@"/v1/auth/native/challenge"],
      @{@"provider": @"apple", @"platform": @"ios"});
  NSString* nonce = [challenge[@"nonce"] isKindOfClass:NSString.class] ? challenge[@"nonce"] : @"";
  NSString* providerNonce = [challenge[@"providerNonce"] isKindOfClass:NSString.class] ? challenge[@"providerNonce"] : @"";
  if (nonce.length == 0 || providerNonce.length == 0) {
    fail(@"로그인 시작 정보를 확인하지 못했어요.");
  }

  dispatch_semaphore_t semaphore = dispatch_semaphore_create(0);
  HeituzAppleSignInDelegate* delegate = [HeituzAppleSignInDelegate new];
  delegate.semaphore = semaphore;

  dispatch_async(dispatch_get_main_queue(), ^{
    ASAuthorizationAppleIDProvider* provider = [ASAuthorizationAppleIDProvider new];
    ASAuthorizationAppleIDRequest* request = [provider createRequest];
    request.requestedScopes = @[ASAuthorizationScopeFullName, ASAuthorizationScopeEmail];
    request.nonce = providerNonce;
    ASAuthorizationController* controller =
        [[ASAuthorizationController alloc] initWithAuthorizationRequests:@[request]];
    controller.delegate = delegate;
    controller.presentationContextProvider = delegate;
    delegate.controller = controller;
    [controller performRequests];
  });

  dispatch_time_t deadline = dispatch_time(DISPATCH_TIME_NOW, (int64_t)kHeituzLoopbackTimeoutMs * NSEC_PER_MSEC);
  long waitResult = dispatch_semaphore_wait(semaphore, deadline);
  dispatch_async(dispatch_get_main_queue(), ^{
    delegate.controller = nil;
  });

  if (waitResult != 0) fail(@"로그인 시간이 초과됐어요.");
  if (delegate.cancelled) fail(@"Apple 로그인이 취소됐어요.");
  if (delegate.errorMessage.length > 0 && delegate.identityToken.length == 0) fail(delegate.errorMessage);
  NSString* idToken = delegate.identityToken;
  if (idToken.length == 0) fail(@"Apple 로그인 토큰을 확인하지 못했어요.");

  NSDictionary* finished = postJson(
      [base stringByAppendingString:@"/v1/auth/native"],
      @{@"provider": @"apple", @"idToken": idToken, @"nonce": nonce, @"platform": @"ios"});
  return normalizeSessionJson(finished);
}

struct BusyGuard {
  ~BusyGuard() { gBusy = false; }
};

template <typename Fn>
std::shared_ptr<Promise<std::string>> runExclusiveAuth(const std::string& cloudBaseUrl, Fn&& fn) {
  return Promise<std::string>::async([cloudBaseUrl, fn = std::forward<Fn>(fn)]() -> std::string {
    bool expected = false;
    if (!gBusy.compare_exchange_strong(expected, true)) {
      throw std::runtime_error("이미 로그인을 진행하고 있어요.");
    }
    BusyGuard guard;
    @autoreleasepool {
      NSString* result = fn([NSString stringWithUTF8String:cloudBaseUrl.c_str()] ?: @"");
      return std::string(result.UTF8String ?: "");
    }
  });
}

class CloudAuthIos final : public margelo::nitro::HybridObject {
public:
  CloudAuthIos() : HybridObject("HeiTuzCloudAuth") {}

  void loadHybridMethods() override {
    HybridObject::loadHybridMethods();
    registerHybrids(this, [](margelo::nitro::Prototype& prototype) {
      prototype.registerHybridMethod<CloudAuthIos>("loginGoogle", &CloudAuthIos::loginGoogle);
      prototype.registerHybridMethod<CloudAuthIos>("loginApple", &CloudAuthIos::loginApple);
    });
  }

  std::shared_ptr<Promise<std::string>> loginGoogle(const std::string& cloudBaseUrl) {
    return runExclusiveAuth(cloudBaseUrl, [](NSString* url) { return loginBlocking(url); });
  }

  std::shared_ptr<Promise<std::string>> loginApple(const std::string& cloudBaseUrl) {
    return runExclusiveAuth(cloudBaseUrl, [](NSString* url) { return loginAppleBlocking(url); });
  }
};

} // namespace

std::shared_ptr<margelo::nitro::HybridObject> createIosCloudAuth() {
  return std::make_shared<CloudAuthIos>();
}

} // namespace heituz
