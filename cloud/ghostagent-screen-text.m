#import <Foundation/Foundation.h>
#import <Vision/Vision.h>

int main(void) {
    @autoreleasepool {
        NSData *image = NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
        VNRecognizeTextRequest *request = [VNRecognizeTextRequest new];
        request.recognitionLevel = VNRequestTextRecognitionLevelAccurate;
        VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithData:image options:@{}];
        if (![handler performRequests:@[request] error:nil]) return 2;
        NSMutableArray *lines = [NSMutableArray array];
        for (VNRecognizedTextObservation *line in request.results) {
            VNRecognizedText *match = [line topCandidates:1].firstObject;
            if (!match) continue;
            [lines addObject:@{@"text": match.string, @"x": @(CGRectGetMidX(line.boundingBox)),
                               @"y": @(1 - CGRectGetMidY(line.boundingBox))}];
        }
        NSData *result = [NSJSONSerialization dataWithJSONObject:lines options:0 error:nil];
        [NSFileHandle.fileHandleWithStandardOutput writeData:result];
    }
    return 0;
}
