#import <AppKit/AppKit.h>
#import <signal.h>

@interface PhoneControls : NSObject <NSApplicationDelegate>
@property (strong) NSPanel *panel;
@property pid_t playerPID;
@end

@implementation PhoneControls
- (void)sendKey:(NSButton *)button {
    NSArray<NSString *> *keys = @[@"KEYCODE_VOLUME_DOWN", @"KEYCODE_VOLUME_UP", @"KEYCODE_POWER"];
    if (button.tag < 0 || button.tag >= (NSInteger)keys.count) return;

    NSTask *task = [NSTask new];
    task.executableURL = [NSURL fileURLWithPath:@"/opt/homebrew/bin/adb"];
    task.arguments = @[@"-s", @"127.0.0.1:5555", @"shell", @"input", @"keyevent", keys[button.tag]];
    NSError *error = nil;
    if (![task launchAndReturnError:&error]) NSLog(@"Controle do GhostPhone indisponível: %@", error.localizedDescription);
}

- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    NSRect screen = NSScreen.mainScreen.visibleFrame;
    NSRect frame = NSMakeRect(NSMinX(screen) + 490, NSMaxY(screen) - 200, 138, 112);
    self.panel = [[NSPanel alloc] initWithContentRect:frame
        styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskUtilityWindow | NSWindowStyleMaskNonactivatingPanel
        backing:NSBackingStoreBuffered defer:NO];
    self.panel.title = @"GhostPhone";
    self.panel.level = NSFloatingWindowLevel;
    self.panel.hidesOnDeactivate = NO;

    NSStackView *stack = [NSStackView new];
    stack.orientation = NSUserInterfaceLayoutOrientationVertical;
    stack.alignment = NSLayoutAttributeCenterX;
    stack.distribution = NSStackViewDistributionFillEqually;
    stack.spacing = 4;
    stack.edgeInsets = NSEdgeInsetsMake(8, 8, 8, 8);
    NSArray<NSString *> *labels = @[@"Volume −", @"Volume +", @"Bloquear / acender"];
    for (NSInteger i = 0; i < (NSInteger)labels.count; i++) {
        NSButton *button = [NSButton buttonWithTitle:labels[i] target:self action:@selector(sendKey:)];
        button.tag = i;
        [stack addArrangedSubview:button];
    }
    self.panel.contentView = stack;
    [self.panel orderFrontRegardless];
    [NSTimer scheduledTimerWithTimeInterval:1 repeats:YES block:^(NSTimer *timer) {
        if (kill(self.playerPID, 0) != 0 || !self.panel.isVisible) {
            [timer invalidate];
            [NSApp terminate:nil];
        }
    }];
}
@end

int main(int argc, const char *argv[]) {
    if (argc != 2 || atoi(argv[1]) <= 1) return 2;
    @autoreleasepool {
        NSApplication *app = NSApplication.sharedApplication;
        [app setActivationPolicy:NSApplicationActivationPolicyAccessory];
        PhoneControls *controls = [PhoneControls new];
        controls.playerPID = atoi(argv[1]);
        app.delegate = controls;
        [app run];
    }
    return 0;
}
